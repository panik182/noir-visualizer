import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Analysis, type AnalysisData, Smoother } from './analysis';
import { type SceneContext, frameAt, renderFrame } from './draw';
import { parseLyrics, toSrt } from './lyrics';
import { postActive } from './post';
import { KIND, MediaStore, trackFrom } from './media';
import type { FfmpegInfo } from './noir';
import { type TrackSpan, chapterText, chapters, trackSpans } from './timeline';
import {
  type Format,
  type Project,
  SIZES,
  type Scene,
  copyScene,
  emptyProject,
  makeImage,
  migrateProject,
  mixDuration,
  trimOf,
} from './types';
import { Icon } from './ui/Icon';
import { LyricsPanel } from './ui/lyrics';
import {
  type Api,
  AudioPanel,
  BackdropPanel,
  ElementsPanel,
  FinishPanel,
  GeneralPanel,
  ImagesPanel,
  type Section,
  TextPanel,
  VisualizerPanel,
} from './ui/panels';
import './App.css';

const RAIL: { id: Section; label: string }[] = [
  { id: 'geral', label: 'Geral' },
  { id: 'audio', label: 'Áudio' },
  { id: 'fundo', label: 'Fundo' },
  { id: 'visualizer', label: 'Visualizer' },
  { id: 'imagens', label: 'Imagens' },
  { id: 'texto', label: 'Texto' },
  { id: 'letra', label: 'Letra' },
  { id: 'elementos', label: 'Elementos' },
  { id: 'acabamento', label: 'Acabamento' },
];

/**
 * What the renderer needs from around a scene. With no track loaded there is
 * no span to fade at or count time from, so the range is left open.
 */
function contextFor(
  p: Project,
  scene: Scene,
  spans: TrackSpan[] | null,
  duration: number,
): SceneContext {
  return {
    spans,
    lyrics: p.lyrics,
    range:
      duration > 0 ? trimOf(p, scene, duration) : { start: 0, end: Number.POSITIVE_INFINITY },
  };
}

/** Edits closer together than this are one step of undo — a slider drag, a word typed. */
const UNDO_MERGE_MS = 600;
const UNDO_DEPTH = 120;

const clock = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** Immutable set-by-path: only the branch that changed is cloned. */
function setIn<T>(obj: T, path: string, value: unknown): T {
  const keys = path.split('.');
  const root: Record<string, unknown> = Array.isArray(obj)
    ? ([...(obj as unknown[])] as unknown as Record<string, unknown>)
    : { ...(obj as object) };

  let cursor = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const child = cursor[keys[i]];
    cursor[keys[i]] = Array.isArray(child) ? [...child] : { ...(child as object) };
    cursor = cursor[keys[i]] as Record<string, unknown>;
  }
  cursor[keys[keys.length - 1]] = value;
  return root as T;
}

const activeIndex = (p: Project) => {
  const i = p.scenes.findIndex(s => s.id === p.activeScene);
  return i < 0 ? 0 : i;
};

type ExportState = {
  running: boolean;
  frame: number;
  total: number;
  startedAt: number;
  message: string;
  output?: string;
  label?: string;
  /** Milliseconds per frame, split by stage — shows where the time goes. */
  cost?: { draw: number; read: number; pipe: number; seek: number; other: number };
  /** Frames per second over the last few seconds, not since the button. */
  rate?: number;
};

export default function App() {
  const [ffmpeg, setFfmpeg] = useState<FfmpegInfo | null>(null);
  const [ffmpegChecked, setFfmpegChecked] = useState(false);
  const [project, setProject] = useState<Project>(emptyProject);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analyzing, setAnalyzing] = useState<{ phase: 'mix' | 'analyze'; ratio: number } | null>(
    null,
  );
  /** The file that is actually played and exported: the joined mix. */
  const [mixPath, setMixPath] = useState<string | null>(null);
  const [section, setSection] = useState<Section>('geral');
  const [vizTab, setVizTab] = useState<'camadas' | 'forma' | 'movimento' | 'efeitos'>('forma');
  const [selection, setSelection] = useState<Record<string, string | null>>({});
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [quality, setQuality] = useState(1);
  const [crf, setCrf] = useState(18);
  const [encoder, setEncoder] = useState('libx264');
  const [gpuEncode, setGpuEncode] = useState(false);
  const [speed, setSpeed] = useState('medium');
  const [audioRate, setAudioRate] = useState(320);
  /** Write the .srt and the chapter list next to the video. */
  const [sidecars, setSidecars] = useState(true);
  /** One file for this format, one per format, or one per track of the playlist. */
  const [exportMode, setExportMode] = useState<'one' | 'all' | 'tracks'>('one');
  /** Two-pass loudness normalisation to where YouTube and Spotify play back. */
  const [normalize, setNormalize] = useState(false);
  /** Picture only — a Spotify Canvas has no sound of its own. */
  const [noAudio, setNoAudio] = useState(false);
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  /** An autosave left by a previous session, until it is opened or discarded. */
  const [recovery, setRecovery] = useState<{ json: string; savedAt: number } | null>(null);
  const [dropping, setDropping] = useState(false);
  /**
   * Bumped by every project load. Opening a project with the same tracks as the
   * one on screen leaves the audio key unchanged, so without this the analysis
   * cleared by the load was never prepared again: the preview fell back to the
   * demo signal and Exportar stayed disabled until the app was restarted.
   */
  const [audioEpoch, setAudioEpoch] = useState(0);
  /** 0 means "fit to the window"; anything else is an explicit zoom. */
  const [zoom, setZoom] = useState(0);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [exportState, setExportState] = useState<ExportState>({
    running: false,
    frame: 0,
    total: 0,
    startedAt: 0,
    message: '',
  });

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const ribbonRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const scratchRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRef = useRef(new MediaStore());
  const smootherRef = useRef(new Smoother());
  const projectRef = useRef(project);
  const analysisRef = useRef(analysis);
  const cancelRef = useRef(false);
  const exportingRef = useRef(false);
  const timeRef = useRef(0);
  const mixPathRef = useRef<string | null>(null);
  const spansRef = useRef<TrackSpan[] | null>(null);
  const undoRef = useRef({ past: [] as Project[], future: [] as Project[], base: project, at: 0, skip: false });
  /** Set by the first real edit: an untouched empty project is never autosaved. */
  const dirtyRef = useRef(false);

  projectRef.current = project;
  analysisRef.current = analysis;
  timeRef.current = time;
  mixPathRef.current = mixPath;

  const scene = project.scenes[activeIndex(project)];
  const [width, height] = SIZES[scene.format];
  const duration = analysis?.duration ?? 0;
  // What the scene on screen would actually render, its own trim or the shared one.
  // Kept as a stable object: panels receive it, and a fresh one every render
  // would defeat the memoised api.
  const { start: rangeStart, end: rangeEnd } = trimOf(project, scene, duration);
  const range = useMemo(() => ({ start: rangeStart, end: rangeEnd }), [rangeStart, rangeEnd]);

  // Where each track sits in the mix. A lone track saved before durations were
  // probed still has the analysis to go by.
  const spans = useMemo(
    () =>
      trackSpans(
        project.tracks.map(t =>
          t.duration > 0 || project.tracks.length > 1 ? t : { ...t, duration },
        ),
        project.crossfade,
      ),
    [project.tracks, project.crossfade, duration],
  );
  spansRef.current = spans;

  const run = useCallback(async (fn: () => Promise<void>) => {
    try {
      setError(null);
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  /* ------------------------------------------------------- edição de cenas */

  // Panels address the scene they are editing; the index is resolved inside the
  // updater so a stale render never writes to the wrong scene.
  const set = useCallback(
    (path: string, value: unknown) =>
      setProject(prev => setIn(prev, `scenes.${activeIndex(prev)}.${path}`, value)),
    [],
  );

  const setField = useCallback(
    (path: string, value: unknown) => setProject(prev => setIn(prev, path, value)),
    [],
  );

  const patchScene = useCallback(
    (patch: Partial<Scene>) =>
      setProject(prev => {
        const scenes = [...prev.scenes];
        const i = activeIndex(prev);
        scenes[i] = { ...scenes[i], ...patch };
        return { ...prev, scenes };
      }),
    [],
  );

  const patchProject = useCallback(
    (patch: Partial<Project>) => setProject(prev => ({ ...prev, ...patch })),
    [],
  );

  const update = useCallback((fn: (p: Project) => Project) => setProject(fn), []);

  /* ------------------------------------------------------ desfazer/refazer */

  // History is recorded from committed states rather than inside the setters,
  // so every edit path is covered without each one knowing about it. Projects
  // are immutable and share every branch that did not change, so a hundred
  // steps cost little more than one.
  useEffect(() => {
    const h = undoRef.current;
    if (project === h.base) return;
    // Switching format tabs is navigation, not an edit.
    const onlyTab = (Object.keys(project) as (keyof Project)[]).every(
      k => k === 'activeScene' || project[k] === h.base[k],
    );
    if (h.skip) {
      // This state is an undo or redo landing, already on the stacks.
      h.skip = false;
    } else if (!onlyTab) {
      const now = performance.now();
      if (now - h.at > UNDO_MERGE_MS) {
        h.past.push(h.base);
        if (h.past.length > UNDO_DEPTH) h.past.shift();
      }
      h.at = now;
      h.future = [];
      dirtyRef.current = true;
    }
    h.base = project;
    setHistory({ undo: h.past.length, redo: h.future.length });
  }, [project]);

  const stepHistory = useCallback((dir: -1 | 1) => {
    if (exportingRef.current) return;
    const h = undoRef.current;
    const from = dir < 0 ? h.past : h.future;
    const to = dir < 0 ? h.future : h.past;
    const target = from.pop();
    if (!target) return;
    to.push(h.base);
    h.skip = true;
    // The next edit always starts a step of its own.
    h.at = 0;
    // Stay on the tab being looked at, as long as it still exists there.
    const tab = projectRef.current.activeScene;
    setProject(
      target.scenes.some(sc => sc.id === tab) ? { ...target, activeScene: tab } : target,
    );
  }, []);

  /** Opening a project is not a step anyone wants to undo into. */
  const resetHistory = (next: Project) => {
    undoRef.current = { past: [], future: [], base: next, at: 0, skip: false };
    setHistory({ undo: 0, redo: 0 });
  };

  /* ---------------------------------------------------- salvamento automático */

  useEffect(() => {
    window.noir.project
      .recover()
      .then(found => found && setRecovery(found))
      .catch(() => {});
  }, []);

  // A few seconds after the last change. Held while a previous session's
  // autosave is still on offer, so new work never overwrites it unseen.
  useEffect(() => {
    if (!dirtyRef.current || recovery) return;
    const id = window.setTimeout(() => {
      if (exportingRef.current) return;
      window.noir.project.autosave(JSON.stringify(projectRef.current)).catch(() => {});
    }, 2500);
    return () => window.clearTimeout(id);
  }, [project, recovery]);

  const loadProject = (loaded: Project) => {
    // A project just opened is what is on disk; nothing to autosave until it changes.
    dirtyRef.current = false;
    setPlaying(false);
    setTime(0);
    setAnalysis(null);
    setAudioEpoch(n => n + 1);
    resetHistory(loaded);
    setProject(loaded);
    setSelection({});
    setZoom(0);
  };

  const addScene = () =>
    setProject(prev => {
      const used = new Set(prev.scenes.map(s => s.format));
      const next = (['9:16', '1:1', '4:5', '16:9'] as Format[]).find(f => !used.has(f));
      const source = prev.scenes[activeIndex(prev)];
      // Duplicating the current look is almost always what you want: same
      // track, same identity, different shape to tune.
      const copy = copyScene(source, next ?? source.format);
      return { ...prev, scenes: [...prev.scenes, copy], activeScene: copy.id };
    });

  const removeScene = (id: string) =>
    setProject(prev => {
      if (prev.scenes.length <= 1) return prev;
      const scenes = prev.scenes.filter(s => s.id !== id);
      return {
        ...prev,
        scenes,
        activeScene: prev.activeScene === id ? scenes[0].id : prev.activeScene,
      };
    });

  const selectScene = (id: string) => {
    setProject(prev => {
      const next = prev.scenes.find(s => s.id === id);
      // Land inside what this format renders, so the preview never shows a
      // moment that would not end up in its file.
      if (next && duration > 0) {
        const cut = trimOf(prev, next, duration);
        if (timeRef.current < cut.start || timeRef.current > cut.end) seek(cut.start);
      }
      return { ...prev, activeScene: id };
    });
    smootherRef.current.reset();
    setSelection({});
  };

  /* --------------------------------------------------------------- ffmpeg */

  // The GPU path only appears if this machine can actually encode H.264 in
  // Annex-B: without that packaging ffmpeg cannot read the stream from a pipe.
  useEffect(() => {
    if (typeof VideoEncoder === 'undefined') return;
    VideoEncoder.isConfigSupported({
      codec: 'avc1.640028',
      width: 1920,
      height: 1080,
      bitrate: 14_000_000,
      framerate: 30,
      avc: { format: 'annexb' },
    })
      .then(r => setGpuEncode(Boolean(r?.supported)))
      .catch(() => setGpuEncode(false));
  }, []);

  useEffect(() => {
    window.noir.ffmpeg.probe().then(info => {
      setFfmpeg(info);
      setFfmpegChecked(true);
      if (info && !info.h264.includes('libx264') && info.h264.length) setEncoder(info.h264[0]);
    });
  }, []);

  /* --------------------------------------------------------------- análise */

  // Re-joining and re-analysing is keyed on the playlist itself: same files, same
  // order, same crossfade means the caches answer instantly.
  const audioKey = `${project.tracks.map(t => t.path).join('|')}|${project.crossfade}|${project.fps}`;

  useEffect(() => {
    if (project.tracks.length === 0) {
      setAnalysis(null);
      setMixPath(null);
      return;
    }

    let cancelled = false;
    const off = window.noir.audio.onProgress(p => {
      if (!cancelled) setAnalyzing(p);
    });
    setAnalyzing({ phase: 'mix', ratio: 0 });

    window.noir.audio
      .prepare({
        tracks: projectRef.current.tracks.map(t => ({ path: t.path })),
        crossfade: projectRef.current.crossfade,
        fps: projectRef.current.fps,
        expected: mixDuration(projectRef.current.tracks, projectRef.current.crossfade),
      })
      .then(data => {
        if (cancelled) return;
        setAnalysis(new Analysis(data as AnalysisData));
        setMixPath(data.path);
      })
      .catch(e => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setAnalyzing(null);
        off();
      });

    return () => {
      cancelled = true;
      off();
    };
  }, [audioKey, project.tracks.length, audioEpoch]);

  /* ----------------------------------------------------------------- mídia */

  useEffect(() => {
    mediaRef.current.sync(project).catch(e => setError(String(e?.message ?? e)));
  }, [project]);

  /* ------------------------------------------------ enquadramento do preview */

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(entries => {
      const r = entries[0].contentRect;
      setBox({ w: r.width, h: r.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Fit means: the whole frame visible, centred, whatever its shape. The canvas
  // is sized to the result instead of being stretched by CSS, so a vertical
  // format cannot end up cropped or oversized.
  const fitScale = box.w > 0 && box.h > 0 ? Math.min(box.w / width, box.h / height) : 0;
  const scale = zoom > 0 ? zoom : fitScale;
  const viewW = Math.max(1, Math.round(width * scale));
  const viewH = Math.max(1, Math.round(height * scale));
  const dpr = Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 2);
  const bitmapW = Math.max(1, Math.round(viewW * dpr));
  const bitmapH = Math.max(1, Math.round(viewH * dpr));

  const stepZoom = (factor: number) =>
    setZoom(Math.min(4, Math.max(0.05, (scale || fitScale || 1) * factor)));

  /* --------------------------------------------------------------- preview */

  useEffect(() => {
    let raf = 0;

    const tick = () => {
      raf = requestAnimationFrame(tick);

      // The preview draws the whole scene every animation frame, off the same
      // media as the export — including the backdrop video the export is
      // seeking. Left running it competes for the decoder and the GPU, and
      // none of that shows up in the export's own timings.
      if (exportingRef.current) return;

      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;

      const audio = audioRef.current;
      // With no track there is nothing to follow, so the demo spectrum runs off
      // the wall clock instead — otherwise the preview would sit frozen.
      const t = analysisRef.current
        ? playing && audio
          ? audio.currentTime
          : timeRef.current
        : performance.now() / 1000;
      if (playing && audio) setTime(t);

      const p = projectRef.current;
      const current = p.scenes[activeIndex(p)];
      const needsBuffer = current.backdrop.motionBlur > 1 || postActive(current.post);
      const around = contextFor(p, current, spansRef.current, analysisRef.current?.duration ?? 0);

      if (needsBuffer) {
        if (!scratchRef.current) scratchRef.current = document.createElement('canvas');
        if (scratchRef.current.width !== canvas.width) {
          scratchRef.current.width = canvas.width;
          scratchRef.current.height = canvas.height;
        }
      }

      renderFrame(
        ctx,
        needsBuffer ? (scratchRef.current?.getContext('2d') ?? null) : null,
        current,
        frameAt(analysisRef.current, t),
        mediaRef.current.map,
        smootherRef.current,
        around,
      );
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  // Keep a backdrop video roughly in step with the audio during preview.
  useEffect(() => {
    const video = mediaRef.current.backdropVideo;
    if (!video) return;
    if (playing) {
      const target = time % (video.duration || 1);
      if (Math.abs(video.currentTime - target) > 0.3) video.currentTime = target;
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [playing, time]);

  /* ------------------------------------------------ fita de energia da faixa */

  useEffect(() => {
    const canvas = ribbonRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!analysis) return;

    // One column per pixel: the loud stretches become visible, so finding the
    // drop does not mean scrubbing blind.
    const per = analysis.frames / W;
    ctx.fillStyle = 'rgba(214,214,226,0.32)';
    for (let x = 0; x < W; x++) {
      let peak = 0;
      const from = Math.floor(x * per);
      const to = Math.min(analysis.frames, Math.floor((x + 1) * per) + 1);
      for (let i = from; i < to; i++) {
        const v = analysis.level(i);
        if (v > peak) peak = v;
      }
      const h = Math.max(1, peak * H);
      ctx.fillRect(x, (H - h) / 2, 1, h);
    }
  }, [analysis]);

  /* ------------------------------------------------------------ transporte */

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !mixPathRef.current) return;
    if (audio.paused) {
      audio
        .play()
        .then(() => setPlaying(true))
        .catch(() => {});
    } else {
      audio.pause();
      setPlaying(false);
    }
  }, []);

  const seek = useCallback((t: number) => {
    setTime(t);
    timeRef.current = t;
    if (audioRef.current) audioRef.current.currentTime = t;
    smootherRef.current.reset();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      // Text fields keep their own undo; sliders, buttons and the canvas use the project's.
      const typing =
        el.tagName === 'TEXTAREA' ||
        (el.tagName === 'INPUT' &&
          !['range', 'checkbox', 'color', 'button'].includes((el as HTMLInputElement).type));
      if ((e.ctrlKey || e.metaKey) && !typing) {
        const key = e.key.toLowerCase();
        if (key === 'z' || key === 'y') {
          e.preventDefault();
          stepHistory(key === 'y' || e.shiftKey ? 1 : -1);
          return;
        }
      }
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      }
      if (e.code === 'ArrowLeft') seek(Math.max(0, timeRef.current - (e.shiftKey ? 10 : 2)));
      if (e.code === 'ArrowRight') seek(timeRef.current + (e.shiftKey ? 10 : 2));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, seek, stepHistory]);

  /* ------------------------------------------------------------------- api */

  const pick = useCallback((kind: 'audio' | 'image' | 'video') => window.noir.media.pick(kind), []);

  const api: Api = useMemo(
    () => ({
      project,
      scene,
      set,
      setProject: setField,
      patchScene,
      patchProject,
      pick,
      duration,
      analyzing,
      section,
      goTo: setSection,
      selection,
      select: (kind: string, id: string | null) => setSelection(s => ({ ...s, [kind]: id })),
      update,
      time,
      playing,
      seek,
      togglePlay,
      spans,
      range,
      audioPath: mixPath,
    }),
    [
      project,
      scene,
      set,
      setField,
      patchScene,
      patchProject,
      pick,
      duration,
      analyzing,
      section,
      selection,
      update,
      time,
      playing,
      seek,
      togglePlay,
      spans,
      range,
      mixPath,
    ],
  );

  const saveProject = () =>
    run(async () => {
      const saved = await window.noir.project.save(JSON.stringify(project, null, 2), project.name);
      // What is on disk now is the project; the safety copy would only offer it back.
      if (saved) await window.noir.project.discardRecovery().catch(() => {});
    });

  const openProject = () =>
    run(async () => {
      const opened = await window.noir.project.open();
      if (!opened) return;
      loadProject(migrateProject(JSON.parse(opened.json)));
    });

  /* ---------------------------------------------------- arrastar e soltar */

  /**
   * Files dropped on the window go where they obviously belong: audio to the
   * playlist, a lyric file to the lyrics, a video to the backdrop, an image to
   * whatever is being edited — the images list, the visualizer centre, or the
   * backdrop otherwise.
   */
  const dropFiles = (files: File[]) =>
    run(async () => {
      const entries = files
        .map(f => ({ path: window.noir.media.pathOf(f), name: f.name }))
        .filter(e => e.path);
      const audio = entries.filter(e => KIND.audio.test(e.name));
      const lyric = entries.find(e => KIND.lyrics.test(e.name));
      const image = entries.find(e => KIND.image.test(e.name));
      const video = entries.find(e => KIND.video.test(e.name));

      if (audio.length) {
        const added = await Promise.all(audio.map(a => trackFrom(a.path, a.name)));
        setProject(prev => ({
          ...prev,
          tracks: [...prev.tracks, ...added],
          ...(prev.tracks.length === 0 ? { name: added[0].name.replace(/\.[^.]+$/, '') } : {}),
        }));
        setSection('audio');
      }
      if (lyric) {
        const file = await window.noir.lyrics.read(lyric.path);
        const lines = parseLyrics(file.text);
        if (lines.length) {
          setProject(prev => ({ ...prev, lyrics: lines }));
          setSection('letra');
        }
      }
      if (video) {
        set('backdrop.mode', 'media');
        set('backdrop.media', { kind: 'video', path: video.path, name: video.name });
        if (!audio.length && !lyric) setSection('fundo');
      } else if (image) {
        if (section === 'imagens') {
          const next = { ...makeImage(), name: image.name.slice(0, 32), src: image.path };
          setProject(prev => {
            const i = activeIndex(prev);
            return setIn(prev, `scenes.${i}.images`, [...prev.scenes[i].images, next]);
          });
          setSelection(sel => ({ ...sel, image: next.id }));
        } else if (section === 'visualizer') {
          set('visualizer.media', image.path);
        } else {
          set('backdrop.mode', 'media');
          set('backdrop.media', { kind: 'image', path: image.path, name: image.name });
          if (!audio.length && !lyric) setSection('fundo');
        }
      }
      if (!audio.length && !lyric && !image && !video) {
        throw new Error('Nenhum arquivo que o Noir saiba usar: áudio, letra, imagem ou vídeo.');
      }
    });

  // The listeners live for the window's lifetime; the latest handler is read
  // through the ref, so they are not torn down and re-added every frame.
  const dropRef = useRef(dropFiles);
  dropRef.current = dropFiles;

  useEffect(() => {
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(true);
    };
    const leave = (e: DragEvent) => {
      // Leaving the window, not just moving between children.
      if (!e.relatedTarget) setDropping(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(false);
      dropRef.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  /* -------------------------------------------------------------- exportar */

  const startExport = () =>
    run(async () => {
      if (!ffmpeg) throw new Error('Configure o FFmpeg antes de exportar.');
      if (!analysis || !mixPath) throw new Error('Importe uma faixa antes de exportar.');

      const perTrack = exportMode === 'tracks' && (spans?.length ?? 0) > 1;
      const targets = exportMode === 'all' ? project.scenes : [scene];
      const chosen = await window.noir.export.pickOutput(`${project.name || 'video'}.mp4`);
      if (!chosen) return;

      if (playing) togglePlay();
      cancelRef.current = false;

      // One video per track, cut at the hand-overs: the same look, a file a
      // release. The scene's fades are what keep the cut mid-crossfade clean.
      if (perTrack && spans) {
        for (const span of spans) {
          if (cancelRef.current) break;
          const name = `${String(span.index + 1).padStart(2, '0')} ${span.name.replace(/[\\/:*?"<>|]+/g, '_')}`;
          await exportScene(
            scene,
            chosen.replace(/\.mp4$/i, ` - ${name}.mp4`),
            `${span.index + 1}/${spans.length} ${span.name}`,
            { start: span.start, end: span.end },
          );
        }
        return;
      }

      for (const target of targets) {
        if (cancelRef.current) break;
        const output =
          targets.length > 1 ? chosen.replace(/\.mp4$/i, ` - ${target.name}.mp4`) : chosen;
        await exportScene(target, output, targets.length > 1 ? target.name : undefined);
      }
    });

  const exportScene = async (
    target: Scene,
    output: string,
    label?: string,
    only?: { start: number; end: number },
  ) => {
    if (!analysis) return;

    const [w, h] = SIZES[target.format];
    const even = (n: number) => Math.round(n / 2) * 2;
    const W = even(w * quality);
    const H = even(h * quality);
    const fps = project.fps;

    const cut = only ?? trimOf(project, target, duration);
    const from = cut.start;
    const to = Math.max(from + 1 / fps, cut.end);
    const startFrame = Math.round(from * fps);
    const endFrame = Math.round(to * fps);
    const total = endFrame - startFrame;

    // Draw on a GPU-backed canvas and copy into a second, software-backed one
    // just to read the pixels. Asking the drawing canvas itself to be
    // read-friendly turns off GPU rasterisation and costs ~4x the time.
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const reader = document.createElement('canvas');
    reader.width = W;
    reader.height = H;
    const readCtx = reader.getContext('2d', { willReadFrequently: true });
    if (!ctx || !readCtx) throw new Error('Não foi possível criar o canvas de exportação.');

    let scratch: CanvasRenderingContext2D | null = null;
    if (target.backdrop.motionBlur > 1 || postActive(target.post)) {
      const s = document.createElement('canvas');
      s.width = W;
      s.height = H;
      scratch = s.getContext('2d');
    }

    exportingRef.current = true;

    // Load this scene's backdrop, which may differ from the one on screen.
    await mediaRef.current.sync(project, true, target.id);
    const video = mediaRef.current.backdropVideo;
    video?.pause();

    const smoother = new Smoother();
    const around: SceneContext = { spans, lyrics: project.lyrics, range: cut };
    setExportState({
      running: true,
      frame: 0,
      total,
      startedAt: performance.now(),
      message: normalize && !noAudio ? 'Medindo o volume…' : 'Codificando…',
      label,
    });

    await window.noir.export.start({
      output,
      width: W,
      height: H,
      fps,
      audioPath: noAudio ? null : mixPathRef.current,
      startTime: from,
      duration: to - from,
      crf,
      encoder,
      preset: speed,
      audioBitrate: audioRate,
      fadeIn: target.fade?.in ?? 0,
      fadeOut: target.fade?.out ?? 0,
      normalize,
    });
    setExportState(s => ({ ...s, message: 'Codificando…' }));

    let costDraw = 0;
    let costRead = 0;
    let costPipe = 0;
    let costSeek = 0;

    // Rate over a moving window. Averaging since the button press folds in
    // spawning ffmpeg and loading the video, so the first minute of a long
    // render reports a speed and a finish time that are simply wrong.
    const recent: number[] = [];

    // A backdrop video costs a full seek per frame — measured at 40 to 80 ms,
    // more than drawing and encoding put together. It only has to be finished
    // by the time the NEXT frame is drawn, so it is started early and runs
    // while this frame is read back and handed to ffmpeg.
    let pending: Promise<unknown> | null =
      video ? mediaRef.current.seek(video, startFrame / fps) : null;
    // A few frames stay in flight, so ffmpeg chews on earlier frames while we
    // draw the next. Measured: depth 3 is where the gain flattens out.
    const queue: Promise<unknown>[] = [];

    // On the GPU path the canvas becomes H.264 without ever coming back to the
    // CPU, and ffmpeg only muxes it. That removes the two most expensive steps
    // at once: the 8 MB readback per frame and the software encode.
    let gpu: VideoEncoder | null = null;
    if (encoder === 'webcodecs') {
      gpu = new VideoEncoder({
        output: chunk => {
          const buf = new Uint8Array(chunk.byteLength);
          chunk.copyTo(buf);
          queue.push(window.noir.export.frame(buf));
        },
        error: () => {},
      });
      gpu.configure({
        codec: 'avc1.640028',
        width: W,
        height: H,
        // The quality slider is a CRF; every 6 points is a doubling of rate.
        bitrate: Math.round(W * H * fps * 0.08 * 2 ** ((23 - crf) / 6)),
        framerate: fps,
        latencyMode: 'quality',
        avc: { format: 'annexb' },
      });
    }

    try {
      for (let i = startFrame; i < endFrame; i++) {
        if (cancelRef.current) break;

        const t = i / fps;

        const tSeek = performance.now();
        if (pending) await pending;
        const t0 = performance.now();

        renderFrame(
          ctx,
          scratch,
          target,
          frameAt(analysis, t),
          mediaRef.current.map,
          smoother,
          around,
        );
        const t1 = performance.now();

        // The video is free again the moment it has been drawn, so the next
        // seek starts here rather than at the top of the next iteration.
        pending =
          video && i + 1 < endFrame ? mediaRef.current.seek(video, (i + 1) / fps) : null;

        let t2: number;
        if (gpu) {
          const done = i - startFrame;
          const vf = new VideoFrame(canvas, {
            timestamp: Math.round((done * 1e6) / fps),
            duration: Math.round(1e6 / fps),
          });
          gpu.encode(vf, { keyFrame: done % (fps * 2) === 0 });
          vf.close();
          t2 = performance.now();
          // Backpressure: let the encoder drain instead of queueing frames up.
          if (gpu.encodeQueueSize > 4) {
            const enc = gpu;
            await new Promise<void>(r => enc.addEventListener('dequeue', () => r(), { once: true }));
          }
          while (queue.length > 8) await queue.shift();
        } else {
          readCtx.drawImage(canvas, 0, 0);
          const pixels = readCtx.getImageData(0, 0, W, H).data;
          t2 = performance.now();
          queue.push(window.noir.export.frame(new Uint8Array(pixels.buffer)));
          if (queue.length >= 3) await queue.shift();
        }
        const t3 = performance.now();

        costSeek += t0 - tSeek;
        costDraw += t1 - t0;
        costRead += t2 - t1;
        costPipe += t3 - t2;

        recent.push(t3);
        if (recent.length > 60) recent.shift();

        if ((i - startFrame) % 5 === 0 || i === endFrame - 1) {
          const done = i - startFrame + 1;
          const span = recent.length > 1 ? recent[recent.length - 1] - recent[0] : 0;
          // Anything not in the four buckets — waiting on the browser between
          // tasks, garbage collection, the UI repainting. If a render is slow
          // and this is where the time is, the loop is not the problem.
          const other = Math.max(0, span / (recent.length - 1 || 1) - (costSeek + costDraw + costRead + costPipe) / done);
          setExportState(s => ({
            ...s,
            frame: done,
            cost: {
              draw: costDraw / done,
              read: costRead / done,
              pipe: costPipe / done,
              seek: costSeek / done,
              other,
            },
            rate: span > 0 ? ((recent.length - 1) / span) * 1000 : 0,
          }));
        }
      }

      if (gpu && !cancelRef.current) await gpu.flush().catch(() => {});

      // On cancel the pending writes fail with a broken pipe; that is expected.
      // A genuine ffmpeg failure still surfaces from finish().
      await Promise.all(queue).catch(() => {});

      if (cancelRef.current) {
        await window.noir.export.cancel();
        setExportState(s => ({ ...s, running: false, message: 'Cancelado.' }));
        return;
      }

      const result = await window.noir.export.finish();
      const written = result?.output ?? output;
      const extras = sidecars ? await writeSidecars(written, cut) : '';
      setExportState(s => ({
        ...s,
        running: false,
        frame: total,
        message: `Pronto.${extras}`,
        output: written,
      }));
    } catch (e) {
      await window.noir.export.cancel().catch(() => {});
      setExportState(s => ({ ...s, running: false, message: 'Falhou.' }));
      throw e;
    } finally {
      // An encoder left open holds GPU resources for the life of the window.
      if (gpu?.state !== 'closed') gpu?.close();
      exportingRef.current = false;
      // Put the on-screen scene's media back.
      await mediaRef.current.sync(project, true).catch(() => {});
    }
  };

  /**
   * Captions and chapters beside the video, timed from its own zero. Failing
   * here never fails the export — the video is already written.
   */
  const writeSidecars = async (output: string, cut: { start: number; end: number }) => {
    const notes: string[] = [];
    try {
      if (project.lyrics.some(l => l.start !== null)) {
        const srt = toSrt(project.lyrics, cut);
        if (srt.trim()) {
          await window.noir.export.sidecar(output, 'srt', srt);
          notes.push('legenda .srt');
        }
      }
      const list = chapters(spans, cut);
      if (list.length > 1) {
        await window.noir.export.sidecar(output, 'chapters', `${chapterText(list, cut.end - cut.start)}\n`);
        notes.push('capítulos');
      }
    } catch (e) {
      return ` Arquivos extras falharam: ${e instanceof Error ? e.message : String(e)}`;
    }
    return notes.length ? ` Junto: ${notes.join(' e ')}.` : '';
  };

  /** The frame on screen, at export resolution, as a PNG — a thumbnail or a cover. */
  const saveFrame = () =>
    run(async () => {
      const [w, h] = SIZES[scene.format];
      const even = (n: number) => Math.round(n / 2) * 2;
      const W = even(w * quality);
      const H = even(h * quality);
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Não foi possível criar o canvas.');
      let scratch: CanvasRenderingContext2D | null = null;
      if (scene.backdrop.motionBlur > 1 || postActive(scene.post)) {
        const s = document.createElement('canvas');
        s.width = W;
        s.height = H;
        scratch = s.getContext('2d');
      }

      const t = timeRef.current;
      const video = mediaRef.current.backdropVideo;
      if (video) await mediaRef.current.seek(video, t);

      // A few frames before this one settle the smoothing, so the still shows
      // the shape the playing preview had rather than one rising from zero.
      const smoother = new Smoother();
      const around = contextFor(project, scene, spans, duration);
      const fps = project.fps;
      for (let i = 8; i >= 0; i--) {
        renderFrame(ctx, scratch, scene, frameAt(analysis, Math.max(0, t - i / fps)), mediaRef.current.map, smoother, around);
      }

      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Não foi possível gerar o PNG.');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const saved = await window.noir.files.savePng(bytes, `${project.name || 'quadro'} - ${Math.floor(t)}s`);
      if (saved) setExportState(s => ({ ...s, running: false, message: 'Quadro salvo.', output: saved }));
    });

  /* -------------------------------------------------------------------- UI */

  if (ffmpegChecked && !ffmpeg) {
    return (
      <main className="setup">
        <h1>Noir Visualizer</h1>
        <p>
          O FFmpeg que vem com o app não respondeu — o antivírus pode ter bloqueado. Abra o Noir
          de novo ou aponte um FFmpeg já instalado na máquina.
        </p>
        <button
          type="button"
          className="primary"
          onClick={() =>
            run(async () => {
              const info = await window.noir.ffmpeg.choose();
              if (info) setFfmpeg(info);
            })
          }
        >
          Selecionar FFmpeg…
        </button>
        {error && <p className="bad">{error}</p>}
      </main>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">
          <Icon name="brand" size={18} />
          Noir
        </span>
        <input
          className="project-name"
          value={project.name}
          aria-label="Nome do projeto"
          onChange={e => setField('name', e.target.value)}
        />
        <div className="history" role="group" aria-label="Histórico">
          <button
            type="button"
            title="Desfazer (Ctrl+Z)"
            aria-label="Desfazer"
            disabled={history.undo === 0}
            onClick={() => stepHistory(-1)}
          >
            ↶
          </button>
          <button
            type="button"
            title="Refazer (Ctrl+Shift+Z)"
            aria-label="Refazer"
            disabled={history.redo === 0}
            onClick={() => stepHistory(1)}
          >
            ↷
          </button>
        </div>
        <div className="spacer" />
        <button type="button" onClick={openProject}>
          Abrir
        </button>
        <button type="button" onClick={saveProject}>
          Salvar
        </button>
        <button
          type="button"
          className="primary"
          disabled={!analysis}
          onClick={() => setShowExport(true)}
        >
          Exportar
        </button>
      </header>

      <div className="body">
        <nav className="rail" aria-label="Seções">
          {RAIL.map(item => (
            <button
              key={item.id}
              type="button"
              className={section === item.id ? 'on' : ''}
              aria-current={section === item.id}
              onClick={() => setSection(item.id)}
            >
              <Icon name={item.id} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <aside className="panel">
          {section === 'geral' && (
            <GeneralPanel api={api} onExport={() => analysis && setShowExport(true)} />
          )}
          {section === 'audio' && <AudioPanel api={api} />}
          {section === 'fundo' && <BackdropPanel api={api} />}
          {section === 'visualizer' && <VisualizerPanel api={api} tab={vizTab} setTab={setVizTab} />}
          {section === 'imagens' && <ImagesPanel api={api} />}
          {section === 'texto' && <TextPanel api={api} />}
          {section === 'letra' && <LyricsPanel api={api} />}
          {section === 'elementos' && <ElementsPanel api={api} />}
          {section === 'acabamento' && <FinishPanel api={api} />}
        </aside>

        <main className="stage">
          <div className="scene-bar">
            <div className="scene-tabs" role="tablist" aria-label="Formatos">
              {project.scenes.map(s => (
                <div key={s.id} className={`scene-tab ${s.id === scene.id ? 'on' : ''}`}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={s.id === scene.id}
                    onClick={() => selectScene(s.id)}
                  >
                    <b>{s.format}</b>
                    <span>{s.name}</span>
                    {s.trim && duration > 0 && (
                      <i>{clock(trimOf(project, s, duration).end - trimOf(project, s, duration).start)}</i>
                    )}
                  </button>
                  {project.scenes.length > 1 && (
                    <button
                      type="button"
                      className="close"
                      title="Remover este formato"
                      onClick={() => removeScene(s.id)}
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))}
              <button
                type="button"
                className="scene-add"
                title="Adicionar um formato com este mesmo visual"
                onClick={addScene}
              >
                +
              </button>
            </div>

            <div className="zoom">
              <button type="button" onClick={() => stepZoom(0.8)} aria-label="Diminuir">
                −
              </button>
              <button
                type="button"
                className={zoom === 0 ? 'on' : ''}
                onClick={() => setZoom(0)}
                title="Enquadrar na janela"
              >
                {zoom === 0 ? 'Ajustar' : `${Math.round(scale * 100)}%`}
              </button>
              <button type="button" onClick={() => stepZoom(1.25)} aria-label="Aumentar">
                +
              </button>
            </div>
          </div>

          <div className="canvas-wrap" ref={wrapRef}>
            {recovery && (
              <div className="recovery">
                <span>
                  Há um projeto não salvo de{' '}
                  {new Date(recovery.savedAt).toLocaleString('pt-BR', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}
                  .
                </span>
                <button
                  type="button"
                  className="primary"
                  onClick={() =>
                    run(async () => {
                      const json = recovery.json;
                      setRecovery(null);
                      loadProject(migrateProject(JSON.parse(json)));
                    })
                  }
                >
                  Recuperar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRecovery(null);
                    window.noir.project.discardRecovery().catch(() => {});
                  }}
                >
                  Descartar
                </button>
              </div>
            )}
            {dropping && (
              <div className="drop-hint">
                Solte aqui — áudio entra na playlist, .lrc/.srt/.ttml na letra, vídeo no fundo,
                imagem no que estiver aberto
              </div>
            )}
            <div className="canvas-hold" style={{ width: viewW, height: viewH }}>
              <canvas
                ref={canvasRef}
                width={bitmapW}
                height={bitmapH}
                style={{ width: viewW, height: viewH }}
              />
              {!analysis && <span className="demo-badge">prévia sem áudio</span>}
            </div>
          </div>

          <div className="transport">
            <button
              type="button"
              className="play"
              onClick={togglePlay}
              disabled={!mixPath}
              aria-label={playing ? 'Pausar' : 'Tocar'}
            >
              <Icon name={playing ? 'pause' : 'play'} size={16} />
            </button>

            <span className="time">{clock(time)}</span>

            <div
              className="scrub"
              role="slider"
              tabIndex={0}
              aria-label="Posição na faixa"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(time)}
              onKeyDown={e => {
                if (e.key === 'ArrowLeft') seek(Math.max(0, time - 2));
                if (e.key === 'ArrowRight') seek(Math.min(duration, time + 2));
              }}
              onPointerDown={e => {
                if (duration <= 0) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const move = (clientX: number) =>
                  seek(
                    Math.max(0, Math.min(duration, ((clientX - rect.left) / rect.width) * duration)),
                  );
                move(e.clientX);
                const onMove = (ev: PointerEvent) => move(ev.clientX);
                const onUp = () => {
                  window.removeEventListener('pointermove', onMove);
                  window.removeEventListener('pointerup', onUp);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
              }}
            >
              <canvas ref={ribbonRef} width={1200} height={44} />
              {duration > 0 && (
                <>
                  <i
                    className="trim"
                    style={{
                      left: `${(range.start / duration) * 100}%`,
                      right: `${100 - (range.end / duration) * 100}%`,
                    }}
                  />
                  {spans &&
                    spans.slice(1).map(s => (
                      <i
                        key={`t${s.index}`}
                        className="mark track"
                        style={{ left: `${(s.start / duration) * 100}%` }}
                        title={`${s.index + 1}. ${s.name}`}
                      />
                    ))}
                  {project.lyrics.map(l =>
                    l.start === null ? null : (
                      <i
                        key={l.id}
                        className="mark lyric"
                        style={{ left: `${(l.start / duration) * 100}%` }}
                      />
                    ),
                  )}
                  <i className="cursor" style={{ left: `${(time / duration) * 100}%` }} />
                </>
              )}
            </div>

            <span className="time dim">{clock(duration)}</span>
          </div>

          {error && (
            <button type="button" className="error-bar" onClick={() => setError(null)}>
              {error}
            </button>
          )}
        </main>
      </div>

      {mixPath && (
        // biome-ignore lint/a11y/useMediaCaption: playback source, not content
        <audio
          ref={audioRef}
          src={window.noir.media.url(mixPath)}
          onEnded={() => setPlaying(false)}
        />
      )}

      {showExport && (
        <div className="modal-backdrop">
          <div className="modal">
            <h2>Exportar vídeo</h2>

            {(project.scenes.length > 1 || (spans?.length ?? 0) > 1) && (
              <div className="ctl">
                <span className="ctl-label">O que exportar</span>
                <select
                  value={exportMode}
                  onChange={e => setExportMode(e.target.value as typeof exportMode)}
                >
                  <option value="one">
                    Só {scene.name} ({scene.format})
                  </option>
                  {project.scenes.length > 1 && (
                    <option value="all">
                      Todos os {project.scenes.length} formatos, um arquivo cada
                    </option>
                  )}
                  {(spans?.length ?? 0) > 1 && (
                    <option value="tracks">
                      Cada faixa num vídeo ({spans?.length} arquivos, formato {scene.format})
                    </option>
                  )}
                </select>
              </div>
            )}

            <div className="ctl">
              <span className="ctl-label">Resolução</span>
              <select value={quality} onChange={e => setQuality(Number(e.target.value))}>
                {([[0.6667, '720p'], [1, '1080p'], [1.3333, '1440p'], [2, '4K']] as const).map(
                  ([q, label]) => (
                    <option key={label} value={q}>
                      {label} — {Math.round((width * q) / 2) * 2}×{Math.round((height * q) / 2) * 2}
                    </option>
                  ),
                )}
              </select>
            </div>

            <div className="ctl">
              <span className="ctl-label">Codificador</span>
              <select value={encoder} onChange={e => setEncoder(e.target.value)}>
                {gpuEncode && (
                  <option value="webcodecs">WebCodecs — GPU, bem mais rápido</option>
                )}
                {(ffmpeg?.h264 ?? ['libx264']).map(e => (
                  <option key={e} value={e}>
                    {e === 'libx264' ? 'libx264 — CPU, melhor qualidade' : `${e} — placa de vídeo`}
                  </option>
                ))}
              </select>
            </div>

            <div className="ctl">
              <span className="ctl-label">Velocidade</span>
              <select
                value={speed}
                disabled={encoder === 'webcodecs'}
                onChange={e => setSpeed(e.target.value)}
              >
                <option value="slow">Caprichada — menor arquivo, mais lenta</option>
                <option value="medium">Equilibrada</option>
                <option value="veryfast">Rápida — arquivo maior</option>
              </select>
            </div>

            <div className="ctl">
              <span className="ctl-label">Áudio</span>
              <select value={audioRate} onChange={e => setAudioRate(Number(e.target.value))}>
                <option value={320}>AAC 320 kb/s — máxima</option>
                <option value={256}>AAC 256 kb/s</option>
                <option value={192}>AAC 192 kb/s — menor arquivo</option>
              </select>
            </div>

            <label className="ctl switch">
              <span className="ctl-label">
                Normalizar volume
                <em>−14 LUFS, o nível em que YouTube e Spotify tocam — medido antes, em duas passadas</em>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={normalize && !noAudio}
                disabled={noAudio}
                onChange={e => setNormalize(e.target.checked)}
              />
              <span className="track" aria-hidden />
            </label>

            <label className="ctl switch">
              <span className="ctl-label">
                Sem áudio
                <em>para Spotify Canvas: 9:16, trecho de 3 a 8 s, até 1080p</em>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={noAudio}
                onChange={e => setNoAudio(e.target.checked)}
              />
              <span className="track" aria-hidden />
            </label>

            <div className="ctl">
              <span className="ctl-label">
                Qualidade <b>{crf}</b>
              </span>
              <input
                type="range"
                min={14}
                max={30}
                value={crf}
                onChange={e => setCrf(Number(e.target.value))}
              />
              <p className="hint">Menor = imagem melhor e arquivo maior.</p>
            </div>

            {(project.lyrics.some(l => l.start !== null) || (spans?.length ?? 0) > 1) && (
              <label className="ctl switch">
                <span className="ctl-label">
                  Salvar legenda e capítulos junto
                  <em>.srt da letra e .txt para a descrição do YouTube</em>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={sidecars}
                  onChange={e => setSidecars(e.target.checked)}
                />
                <span className="track" aria-hidden />
              </label>
            )}

            {(scene.fade.in > 0 || scene.fade.out > 0) && exportMode !== 'all' && (
              <p className="hint">
                Fade de {scene.fade.in}s na entrada e {scene.fade.out}s na saída, na imagem e no áudio.
              </p>
            )}

            {exportMode === 'tracks' && spans && spans.length > 1 ? (
              <dl className="ranges">
                {spans.map(sp => (
                  <div key={sp.index}>
                    <dt>
                      {sp.index + 1}. {sp.name}
                    </dt>
                    <dd>
                      {clock(sp.start)} → {clock(sp.end)} · {clock(sp.end - sp.start)}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : exportMode === 'all' ? (
              <dl className="ranges">
                {project.scenes.map(s => {
                  const cut = trimOf(project, s, duration);
                  return (
                    <div key={s.id}>
                      <dt>
                        {s.name} <b>{s.format}</b>
                      </dt>
                      <dd>
                        {clock(cut.start)} → {clock(cut.end)} · {clock(cut.end - cut.start)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            ) : (
              <p className="hint">
                Trecho {clock(range.start)} → {clock(range.end)} ·{' '}
                {Math.round((range.end - range.start) * project.fps)} quadros a {project.fps} fps
              </p>
            )}

            {exportState.running && (
              <>
                <progress value={exportState.frame} max={exportState.total} />
                {exportState.frame === 0 && <p className="hint">{exportState.message}</p>}
                {exportState.cost && (
                  <p className="hint">
                    desenho {exportState.cost.draw.toFixed(1)} ms · leitura{' '}
                    {exportState.cost.read.toFixed(1)} ms · ffmpeg{' '}
                    {exportState.cost.pipe.toFixed(1)} ms · vídeo{' '}
                    {exportState.cost.seek.toFixed(1)} ms · outro{' '}
                    {exportState.cost.other.toFixed(1)} ms
                  </p>
                )}
                <p className="hint">
                  {exportState.label ? `${exportState.label} · ` : ''}
                  {exportState.frame} / {exportState.total} quadros
                  {exportState.frame > 10 &&
                    (() => {
                      const rate =
                        exportState.rate ||
                        exportState.frame / ((performance.now() - exportState.startedAt) / 1000);
                      if (!rate) return '';
                      return ` · ${rate.toFixed(1)} q/s · faltam ${clock(
                        (exportState.total - exportState.frame) / rate,
                      )}`;
                    })()}
                </p>
              </>
            )}

            {!exportState.running && exportState.message && (
              <p
                className={
                  exportState.message.startsWith('Pronto') || exportState.message === 'Quadro salvo.'
                    ? 'ok'
                    : 'hint'
                }
              >
                {exportState.message}{' '}
                {exportState.output && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => window.noir.export.reveal(exportState.output as string)}
                  >
                    Abrir pasta
                  </button>
                )}
              </p>
            )}

            {error && <p className="bad">{error}</p>}

            <div className="btn-row end">
              {exportState.running ? (
                <button
                  type="button"
                  onClick={() => {
                    cancelRef.current = true;
                  }}
                >
                  Cancelar
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    title="O quadro do cursor, na resolução escolhida — para thumbnail ou capa"
                    onClick={saveFrame}
                  >
                    Salvar quadro (PNG)
                  </button>
                  <button type="button" onClick={() => setShowExport(false)}>
                    Fechar
                  </button>
                  <button type="button" className="primary" onClick={startExport}>
                    Exportar
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
