import type { MediaMap } from './draw';
import { type Project, type Track, makeTrack } from './types';

/** Extensions by what they become when picked or dropped. */
export const KIND = {
  audio: /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i,
  lyrics: /\.(lrc|srt|ttml|xml|txt)$/i,
  image: /\.(jpe?g|png|webp|gif|avif)$/i,
  video: /\.(mp4|mov|webm|mkv|avi)$/i,
};

/**
 * A playlist entry for a file: its duration, and "Artist - Title" from its
 * tags when it has them, so {artista}, {titulo} and the chapters read right
 * without retyping.
 */
export async function trackFrom(path: string, name: string): Promise<Track> {
  const [seconds, tags] = await Promise.all([
    window.noir.audio.duration(path),
    window.noir.audio.tags(path).catch(() => ({ artist: '', title: '' })),
  ]);
  const label = tags.title ? (tags.artist ? `${tags.artist} - ${tags.title}` : tags.title) : name;
  return {
    ...makeTrack(path, label, seconds),
    ...(tags.title ? { artist: tags.artist, title: tags.title } : {}),
  };
}

const url = (p: string) => window.noir.media.url(p);

function loadImage(path: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    // Must be set before src. Without it the export canvas becomes tainted and
    // getImageData throws on any project that uses an image.
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Não foi possível abrir a imagem: ${path}`));
    img.src = url(path);
  });
}

function loadVideo(path: string) {
  return new Promise<HTMLVideoElement>((resolve, reject) => {
    const el = document.createElement('video');
    el.crossOrigin = 'anonymous';
    el.muted = true;
    el.loop = true;
    el.playsInline = true;
    el.preload = 'auto';
    el.onloadeddata = () => resolve(el);
    el.onerror = () => reject(new Error(`Não foi possível abrir o vídeo: ${path}`));
    el.src = url(path);
  });
}

/**
 * Every image every scene needs, keyed by the element that uses it. All scenes
 * are loaded, not just the active one, so switching format tabs is instant.
 */
function requirements(p: Project) {
  const wanted = new Map<string, string>();
  for (const scene of p.scenes) {
    if (scene.visualizer.media) wanted.set(`viz:${scene.id}`, scene.visualizer.media);
    for (const el of scene.images) if (el.src) wanted.set(el.id, el.src);
    for (const el of scene.particles) if (el.shape === 'image' && el.src) wanted.set(el.id, el.src);
  }
  return wanted;
}

/** Backdrop of the scene being previewed or exported. */
function activeScene(p: Project) {
  return p.scenes.find(s => s.id === p.activeScene) ?? p.scenes[0];
}

/**
 * Keeps decoded media alive across renders, keyed by file path. The live map
 * handed to the renderer is only ever replaced whole, so a redraw in the middle
 * of a reload never sees a half-populated scene.
 */
export class MediaStore {
  private images = new Map<string, HTMLImageElement>();
  private videos = new Map<string, HTMLVideoElement>();
  private signature = '';

  readonly map: MediaMap = { backdrop: null, images: new Map() };

  /** Loads what the project references now. Cheap when nothing media changed. */
  async sync(project: Project, force = false, sceneId?: string) {
    const wanted = requirements(project);
    const scene = sceneId ? (project.scenes.find(s => s.id === sceneId) ?? activeScene(project)) : activeScene(project);
    const backdropPath = scene.backdrop.mode === 'media' ? (scene.backdrop.media?.path ?? '') : '';
    const signature = `${backdropPath}|${[...wanted].map(([k, v]) => `${k}:${v}`).join('|')}`;

    if (!force && signature === this.signature) return;
    this.signature = signature;

    const next = new Map<string, CanvasImageSource>();
    for (const [id, path] of wanted) {
      const img = this.images.get(path) ?? (await this.image(path).catch(() => null));
      if (img) next.set(id, img);
    }

    let backdrop: CanvasImageSource | null = null;
    const ref = scene.backdrop.media;
    if (backdropPath && ref) {
      backdrop =
        ref.kind === 'image'
          ? (this.images.get(ref.path) ?? (await this.image(ref.path).catch(() => null)))
          : (this.videos.get(ref.path) ?? (await this.video(ref.path).catch(() => null)));
    }

    this.map.images = next;
    this.map.backdrop = backdrop;
  }

  get backdropVideo(): HTMLVideoElement | null {
    return this.map.backdrop instanceof HTMLVideoElement ? this.map.backdrop : null;
  }

  private async image(path: string) {
    const img = await loadImage(path);
    this.images.set(path, img);
    return img;
  }

  /**
   * Backdrop videos load from an all-intra copy, built once and cached.
   *
   * A delivery encode can carry a single keyframe for the whole clip, and then
   * every seek walks the decoder forward from the start — measured at 64 ms per
   * exported frame against 27 ms on the all-intra copy. Preparing it is a few
   * seconds; if it cannot be built the original is used and everything still
   * works, only slower.
   */
  private async video(path: string) {
    const source = await window.noir.media.proxy(path).catch(() => path);
    const el = await loadVideo(source);
    this.videos.set(path, el);
    return el;
  }

  /** Frame-accurate seek — the export needs the frame to actually be there. */
  seek(el: HTMLVideoElement, time: number) {
    const target = el.duration ? time % el.duration : time;
    if (Math.abs(el.currentTime - target) < 0.001) return Promise.resolve();
    return new Promise<void>(resolve => {
      const done = () => {
        el.removeEventListener('seeked', done);
        resolve();
      };
      el.addEventListener('seeked', done);
      el.currentTime = target;
    });
  }

  dispose() {
    for (const v of this.videos.values()) {
      v.pause();
      v.src = '';
    }
    this.videos.clear();
    this.images.clear();
  }
}
