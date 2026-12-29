// Sandboxed preload: CommonJS only, no node APIs beyond electron's own.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('noir', {
  ffmpeg: {
    probe: () => invoke('ffmpeg:probe'),
    choose: () => invoke('ffmpeg:choose'),
  },
  tools: {
    writeIcon: (size, dataUrl) => invoke('tools:writeIcon', size, dataUrl),
  },
  fonts: {
    list: () => invoke('fonts:list'),
  },
  media: {
    pick: kind => invoke('media:pick', kind),
    /** Local path → URL the renderer can load with webSecurity on. */
    url: p => `noir://local/${encodeURIComponent(p)}`,
    /** All-intra copy of a video, so seeking it per frame is not ruinous. */
    proxy: p => invoke('media:proxy', p),
    /** Path of a file dropped on the window — the documented way under sandbox. */
    pathOf: file => webUtils.getPathForFile(file),
  },
  audio: {
    duration: file => invoke('audio:duration', file),
    tags: file => invoke('audio:tags', file),
    /** Embedded cover art as a cached PNG, or null. */
    cover: file => invoke('audio:cover', file),
    prepare: options => invoke('audio:prepare', options),
    onProgress: cb => {
      const handler = (_e, ratio) => cb(ratio);
      ipcRenderer.on('audio:progress', handler);
      return () => ipcRenderer.off('audio:progress', handler);
    },
  },
  lyrics: {
    open: () => invoke('lyrics:open'),
    read: file => invoke('lyrics:read', file),
  },
  whisper: {
    info: () => invoke('whisper:info'),
    choose: kind => invoke('whisper:choose', kind),
    transcribe: options => invoke('whisper:transcribe', options),
    cancel: () => invoke('whisper:cancel'),
    onProgress: cb => {
      const handler = (_e, ratio) => cb(ratio);
      ipcRenderer.on('whisper:progress', handler);
      return () => ipcRenderer.off('whisper:progress', handler);
    },
  },
  files: {
    /** Content only; the destination is chosen in a save dialog. */
    saveText: (text, suggested, kind) => invoke('file:saveText', { text, suggested, kind }),
    savePng: (bytes, suggested) => invoke('file:savePng', { bytes, suggested }),
  },
  project: {
    save: (json, name) => invoke('project:save', { json, name }),
    open: () => invoke('project:open'),
    listPresets: () => invoke('preset:list'),
    savePreset: (name, json) => invoke('preset:save', { name, json }),
    deletePreset: file => invoke('preset:delete', file),
    autosave: json => invoke('project:autosave', json),
    recover: () => invoke('project:recover'),
    discardRecovery: () => invoke('project:discardRecovery'),
  },
  update: {
    info: () => invoke('update:info'),
    pickSource: () => invoke('update:pickSource'),
    check: () => invoke('update:check'),
    apply: () => invoke('update:apply'),
  },
  export: {
    pickOutput: suggested => invoke('export:pickOutput', suggested),
    tempPath: name => invoke('export:tempPath', name),
    start: options => invoke('export:start', options),
    frame: bytes => invoke('export:frame', bytes),
    finish: () => invoke('export:finish'),
    /** .srt or chapters beside a video exported this session. */
    sidecar: (output, kind, text) => invoke('export:sidecar', { output, kind, text }),
    cancel: () => invoke('export:cancel'),
    reveal: target => invoke('shell:reveal', target),
  },
});
