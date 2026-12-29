export type FfmpegInfo = {
  path: string;
  version: string;
  /** H.264 encoders this build actually has. Empty = cannot export. */
  h264: string[];
  aac: string[];
};

export type PickedFile = { path: string; name: string };

export type PrepareOptions = {
  tracks: { path: string }[];
  crossfade: number;
  fps: number;
  /** Expected mix length, so the join can report progress. */
  expected: number;
};

export type AnalysisPayload = {
  /** The file that was actually analysed — the joined mix, or the lone track. */
  path: string;
  mixed: boolean;
  data: Uint8Array;
  frames: number;
  fps: number;
  bins: number;
  wavePoints: number;
  linearBins: number;
  duration: number;
  reference: { bass: number; wide: number; full: number };
};

export type UpdateInfo = {
  status:
    | 'dev'
    | 'no-portable'
    | 'unset'
    | 'no-manifest'
    | 'bad-manifest'
    | 'incomplete'
    | 'same-folder'
    | 'current'
    | 'available';
  current: string;
  /** 'portable' replaces one .exe; 'installed' replaces the whole folder. */
  mode: 'portable' | 'installed';
  version?: string;
  payload?: string;
  source?: string;
  notes?: string;
};

export type WhisperInfo = {
  exe: string;
  model: string;
  exeOk: boolean;
  modelOk: boolean;
  ready: boolean;
  /** The model has DTW alignment heads: word times are precise. */
  precise: boolean;
};

export type ExportOptions = {
  output: string;
  width: number;
  height: number;
  fps: number;
  audioPath: string | null;
  startTime: number;
  duration: number;
  crf: number;
  encoder: string;
  preset: string;
  /** AAC kbit/s: 128, 192, 256 or 320. */
  audioBitrate?: number;
  /** Seconds of audio fade at the ends of the cut. */
  fadeIn?: number;
  fadeOut?: number;
  /** Two-pass loudness normalisation to -14 LUFS. */
  normalize?: boolean;
};

declare global {
  interface Window {
    noir: {
      ffmpeg: {
        probe: () => Promise<FfmpegInfo | null>;
        choose: () => Promise<FfmpegInfo | null>;
      };
      tools: {
        writeIcon: (size: number, dataUrl: string) => Promise<boolean>;
      };
      fonts: {
        list: () => Promise<string[]>;
      };
      media: {
        pick: (kind: 'audio' | 'image' | 'video') => Promise<PickedFile | null>;
        url: (path: string) => string;
        proxy: (path: string) => Promise<string>;
        pathOf: (file: File) => string;
      };
      audio: {
        duration: (file: string) => Promise<number>;
        tags: (file: string) => Promise<{ artist: string; title: string }>;
        cover: (file: string) => Promise<string | null>;
        prepare: (options: PrepareOptions) => Promise<AnalysisPayload>;
        onProgress: (
          cb: (progress: { phase: 'mix' | 'analyze'; ratio: number }) => void,
        ) => () => void;
      };
      lyrics: {
        open: () => Promise<{ name: string; text: string } | null>;
        read: (file: string) => Promise<{ name: string; text: string }>;
      };
      whisper: {
        info: () => Promise<WhisperInfo>;
        choose: (kind: 'exe' | 'model') => Promise<WhisperInfo>;
        transcribe: (options: {
          audioPath: string;
          start: number;
          end: number;
          language: string;
        }) => Promise<{ text: string; start: number; end: number }[] | null>;
        cancel: () => Promise<boolean>;
        onProgress: (cb: (ratio: number) => void) => () => void;
      };
      files: {
        saveText: (text: string, suggested: string, kind: 'lrc' | 'srt' | 'txt') => Promise<string | null>;
        savePng: (bytes: Uint8Array, suggested: string) => Promise<string | null>;
      };
      project: {
        save: (json: string, name: string) => Promise<string | null>;
        open: () => Promise<{ path: string; json: string } | null>;
        listPresets: () => Promise<{ file: string; name: string; data: string }[]>;
        savePreset: (name: string, json: string) => Promise<string>;
        deletePreset: (file: string) => Promise<boolean>;
        autosave: (json: string) => Promise<boolean>;
        recover: () => Promise<{ json: string; savedAt: number } | null>;
        discardRecovery: () => Promise<boolean>;
      };
      update: {
        info: () => Promise<{ version: string; source: string; packaged: boolean }>;
        pickSource: () => Promise<string | null>;
        check: () => Promise<UpdateInfo>;
        apply: () => Promise<{ version: string }>;
      };
      export: {
        pickOutput: (suggested: string) => Promise<string | null>;
        tempPath: (name: string) => Promise<string>;
        start: (
          options: ExportOptions,
        ) => Promise<{ output: string; args: string[]; loudness: number | null }>;
        frame: (bytes: Uint8Array) => Promise<boolean>;
        finish: () => Promise<{ cancelled: boolean; output?: string }>;
        sidecar: (output: string, kind: 'srt' | 'chapters', text: string) => Promise<string>;
        cancel: () => Promise<{ cancelled: boolean }>;
        reveal: (target: string) => Promise<void>;
      };
    };
  }
}
