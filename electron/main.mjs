import fs from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BrowserWindow, app, dialog, ipcMain, net, protocol, shell } from 'electron';
import { analyze } from './analyze.mjs';
import * as exporter from './exporter.mjs';
import { listFonts } from './fonts.mjs';
import { probe, probeDuration } from './ffmpeg.mjs';
import { mix } from './mixer.mjs';
import { read, write } from './settings.mjs';
import { videoProxy } from './proxy.mjs';
import { extractCover, readTags } from './tags.mjs';
import { cancelTranscription, dtwPreset, probeWhisper, transcribe, validModel } from './whisper.mjs';
import * as updater from './updater.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const devUrl = process.env.VITE_DEV_SERVER_URL;

const userDir = () => app.getPath('userData');
const cacheDir = () => path.join(userDir(), 'analysis-cache');
const proxyDir = () => path.join(userDir(), 'video-proxies');
const presetDir = () => path.join(userDir(), 'presets');
const mixDir = () => path.join(userDir(), 'mixes');
const coverDir = () => path.join(userDir(), 'covers');
const autosaveFile = () => path.join(userDir(), 'autosave.noir.json');

// Local media is served over noir:// instead of file://, so the renderer keeps
// webSecurity on and still streams big audio/video by range.
const MIME = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const mimeOf = file => MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'noir',
    // corsEnabled matters for export: without it the images drawn from this
    // scheme taint the canvas and getImageData throws.
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0a0a0d',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(dir, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  if (process.env.NOIR_BENCH || process.env.NOIR_TOOLS) {
    // Forward renderer logs so the benchmark table lands on stdout.
    win.webContents.on('console-message', (...args) => {
      const message = typeof args[0] === 'object' ? args[0]?.message : args[1];
      if (typeof message === 'string' && message.startsWith('ICON')) {
        console.log(message);
        if (message.includes('FIM')) app.quit();
      }
      if (typeof message === 'string' && message.startsWith('BENCH')) {
        console.log(message.slice(6));
        if (message.includes('FIM')) app.quit();
      }
    });
  }

  win.once('ready-to-show', () => win.show());

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (devUrl) win.loadURL(devUrl);
  else win.loadFile(path.join(dir, '../dist/index.html'));

  return win;
}

async function ffmpegPath() {
  const info = await probe(read().ffmpegPath);
  if (!info) throw new Error('FFmpeg não configurado.');
  return info.path;
}

/* ---------------------------------------------------------------- ffmpeg */

ipcMain.handle('fonts:list', () => listFonts());

// Build-time only: renders the icon set. Never registered in the shipped app.
if (process.env.NOIR_TOOLS) {
  ipcMain.handle('tools:writeIcon', (event, size, dataUrl) => {
    const dir = process.env.NOIR_ICON_DIR ?? '.';
    fs.mkdirSync(dir, { recursive: true });
    const body = dataUrl.slice(dataUrl.indexOf(',') + 1);
    fs.writeFileSync(path.join(dir, `icon-${size}.png`), Buffer.from(body, 'base64'));
    return true;
  });
}

ipcMain.handle('ffmpeg:probe', () => probe(read().ffmpegPath));

ipcMain.handle('ffmpeg:choose', async event => {
  const { canceled, filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(event.sender),
    {
      title: 'Selecione o executável do FFmpeg',
      properties: ['openFile'],
      filters:
        process.platform === 'win32' ? [{ name: 'Executável', extensions: ['exe'] }] : undefined,
    },
  );
  if (canceled || !filePaths[0]) return null;

  const info = await probe(filePaths[0], true);
  if (!info) throw new Error(`Não respondeu como FFmpeg: ${filePaths[0]}`);

  write({ ffmpegPath: info.path });
  return info;
});

/* ----------------------------------------------------------------- media */

const FILTERS = {
  audio: [{ name: 'Áudio', extensions: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus'] }],
  image: [{ name: 'Imagem', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'] }],
  video: [{ name: 'Vídeo', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi'] }],
};

ipcMain.handle('media:pick', async (event, kind) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(event.sender),
    { title: 'Selecionar arquivo', properties: ['openFile'], filters: FILTERS[kind] },
  );
  if (canceled || !filePaths[0]) return null;
  return { path: filePaths[0], name: path.basename(filePaths[0]) };
});

ipcMain.handle('media:proxy', async (event, file) => {
  try {
    const ff = await ffmpegPath();
    return await videoProxy({
      ffmpegPath: ff,
      file,
      cacheDir: proxyDir(),
      duration: await probeDuration(ff, file).catch(() => 0),
    });
  } catch {
    return file;
  }
});

/* --------------------------------------------------------------- análise */

ipcMain.handle('audio:duration', async (event, file) => probeDuration(await ffmpegPath(), file));

ipcMain.handle('audio:tags', async (event, file) => readTags(await ffmpegPath(), String(file)));

ipcMain.handle('audio:cover', async (event, file) => extractCover(await ffmpegPath(), String(file), coverDir()));

// Joins the playlist, then analyses the result. Two phases, one call: the
// renderer only ever deals with a single finished piece of audio.
ipcMain.handle('audio:prepare', async (event, { tracks, crossfade, fps, expected }) => {
  const bin = await ffmpegPath();
  const report = (phase, ratio) => event.sender.send('audio:progress', { phase, ratio });

  const mixed = await mix({
    ffmpegPath: bin,
    tracks,
    crossfade,
    cacheDir: mixDir(),
    expected,
    onProgress: ratio => report('mix', ratio),
  });

  const result = await analyze({
    ffmpegPath: bin,
    file: mixed.path,
    fps,
    cacheDir: cacheDir(),
    onProgress: ratio => report('analyze', ratio),
  });
  // Buffer crosses IPC as a Uint8Array; no copy back in the renderer.
  return { ...result, path: mixed.path, mixed: mixed.mixed };
});

/* ------------------------------------------------------------- projetos */

ipcMain.handle('project:save', async (event, { json, name }) => {
  const { canceled, filePath } = await dialog.showSaveDialog(
    BrowserWindow.fromWebContents(event.sender),
    {
      title: 'Salvar projeto',
      defaultPath: `${name || 'projeto'}.noir.json`,
      filters: [{ name: 'Projeto Noir', extensions: ['json'] }],
    },
  );
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, json);
  return filePath;
});

ipcMain.handle('project:open', async event => {
  const { canceled, filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(event.sender),
    {
      title: 'Abrir projeto',
      properties: ['openFile'],
      filters: [{ name: 'Projeto Noir', extensions: ['json'] }],
    },
  );
  if (canceled || !filePaths[0]) return null;
  return { path: filePaths[0], json: fs.readFileSync(filePaths[0], 'utf8') };
});

/* ------------------------------------------------------- whisper (letra) */

async function whisperInfo() {
  const { whisperPath = '', whisperModel = '' } = read();
  const exeOk = await probeWhisper(whisperPath);
  const modelOk = validModel(whisperModel);
  return {
    exe: whisperPath,
    model: whisperModel,
    exeOk,
    modelOk,
    ready: exeOk && modelOk,
    // Without DTW the first word of a phrase can land seconds early.
    precise: Boolean(dtwPreset(whisperModel)),
  };
}

ipcMain.handle('whisper:info', () => whisperInfo());

ipcMain.handle('whisper:choose', async (event, kind) => {
  const exe = kind === 'exe';
  const { canceled, filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(event.sender),
    exe
      ? {
          title: 'Selecione o whisper-cli do whisper.cpp',
          properties: ['openFile'],
          filters:
            process.platform === 'win32' ? [{ name: 'Executável', extensions: ['exe'] }] : undefined,
        }
      : {
          title: 'Selecione um modelo do whisper.cpp (ggml-*.bin)',
          properties: ['openFile'],
          filters: [{ name: 'Modelo ggml', extensions: ['bin'] }],
        },
  );
  if (canceled || !filePaths[0]) return whisperInfo();
  if (exe) {
    if (!(await probeWhisper(filePaths[0]))) throw new Error(`Não respondeu como whisper-cli: ${filePaths[0]}`);
    write({ whisperPath: filePaths[0] });
  } else {
    if (!validModel(filePaths[0])) throw new Error('Isso não parece um modelo ggml do whisper.cpp (.bin).');
    write({ whisperModel: filePaths[0] });
  }
  return whisperInfo();
});

ipcMain.handle('whisper:transcribe', async (event, { audioPath, start, end, language }) => {
  const info = await whisperInfo();
  if (!info.ready) throw new Error('Configure o whisper-cli e o modelo primeiro.');
  const file = String(audioPath);
  if (!fs.existsSync(file)) throw new Error('Áudio não encontrado.');
  return transcribe({
    ffmpegPath: await ffmpegPath(),
    whisperPath: info.exe,
    modelPath: info.model,
    audioPath: file,
    start: Number(start) || 0,
    end: Number(end) || undefined,
    language: String(language || 'auto'),
    onProgress: ratio => event.sender.send('whisper:progress', ratio),
  });
});

ipcMain.handle('whisper:cancel', () => cancelTranscription());

/* ---------------------------------------------------- salvamento automático */

// One file in the app's data folder, rewritten as the project changes. Only
// ever this path — the renderer hands over the content, never a destination.
const AUTOSAVE_LIMIT = 32 * 1024 * 1024;

ipcMain.handle('project:autosave', (event, json) => {
  if (typeof json !== 'string' || json.length > AUTOSAVE_LIMIT) return false;
  fs.mkdirSync(userDir(), { recursive: true });
  // Written beside and renamed over, so a crash mid-write never leaves half a project.
  const tmp = `${autosaveFile()}.part`;
  fs.writeFileSync(tmp, json);
  fs.renameSync(tmp, autosaveFile());
  return true;
});

ipcMain.handle('project:recover', () => {
  try {
    const stat = fs.statSync(autosaveFile());
    return { json: fs.readFileSync(autosaveFile(), 'utf8'), savedAt: stat.mtimeMs };
  } catch {
    return null;
  }
});

ipcMain.handle('project:discardRecovery', () => {
  fs.rmSync(autosaveFile(), { force: true });
  return true;
});

ipcMain.handle('preset:list', () => {
  const d = presetDir();
  if (!fs.existsSync(d)) return [];
  return fs
    .readdirSync(d)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try {
        return { file: f, ...JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')) };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
});

ipcMain.handle('preset:save', (event, { name, json }) => {
  const d = presetDir();
  fs.mkdirSync(d, { recursive: true });
  const file = `${name.replace(/[^\w\-. ]+/g, '_')}.json`;
  fs.writeFileSync(path.join(d, file), json);
  return file;
});

ipcMain.handle('preset:delete', (event, file) => {
  const target = path.join(presetDir(), path.basename(file));
  if (fs.existsSync(target)) fs.unlinkSync(target);
  return true;
});

/* ----------------------------------------------------- letras e arquivos */

/** Lyrics files are text; anything this big is not one. */
const TEXT_LIMIT = 4 * 1024 * 1024;
const LYRIC_EXTENSIONS = ['lrc', 'srt', 'ttml', 'xml', 'txt'];

function readLyricFile(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!LYRIC_EXTENSIONS.includes(ext)) throw new Error('Não é um arquivo de letra.');
  if (fs.statSync(file).size > TEXT_LIMIT) throw new Error('Arquivo grande demais para ser uma letra.');
  return { name: path.basename(file), text: fs.readFileSync(file, 'utf8') };
}

const TEXT_KINDS = {
  lrc: { name: 'Letra sincronizada (LRC)', extensions: ['lrc'] },
  srt: { name: 'Legenda (SRT)', extensions: ['srt'] },
  txt: { name: 'Texto', extensions: ['txt'] },
};

ipcMain.handle('lyrics:open', async event => {
  const { canceled, filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(event.sender),
    {
      title: 'Importar letra',
      properties: ['openFile'],
      filters: [{ name: 'Letra', extensions: LYRIC_EXTENSIONS }],
    },
  );
  if (canceled || !filePaths[0]) return null;
  return readLyricFile(filePaths[0]);
});

// A lyric file dropped on the window. Only lyric extensions, only text-sized.
ipcMain.handle('lyrics:read', (event, file) => readLyricFile(String(file)));

// The renderer hands over content only. Where it lands is chosen here, in a
// dialog, so this cannot be used to write anywhere the user did not pick.
ipcMain.handle('file:saveText', async (event, { text, suggested, kind }) => {
  const filter = TEXT_KINDS[kind];
  if (!filter) throw new Error('Tipo de arquivo não suportado.');
  if (typeof text !== 'string' || text.length > TEXT_LIMIT) throw new Error('Conteúdo inválido.');
  const { canceled, filePath } = await dialog.showSaveDialog(
    BrowserWindow.fromWebContents(event.sender),
    {
      title: 'Salvar arquivo',
      defaultPath: `${path.basename(String(suggested || 'arquivo')).replace(/\.(lrc|srt|txt|png|mp4|json)$/i, '')}.${filter.extensions[0]}`,
      filters: [filter],
    },
  );
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, text, 'utf8');
  return filePath;
});

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

ipcMain.handle('file:savePng', async (event, { bytes, suggested }) => {
  // Only ever a PNG, and a sane size for one frame up to 4K.
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > 64 * 1024 * 1024 ||
    PNG_SIGNATURE.some((b, i) => bytes[i] !== b)
  ) {
    throw new Error('Imagem inválida.');
  }
  const { canceled, filePath } = await dialog.showSaveDialog(
    BrowserWindow.fromWebContents(event.sender),
    {
      title: 'Salvar quadro',
      defaultPath: `${path.basename(String(suggested || 'quadro')).replace(/\.(lrc|srt|txt|png|mp4|json)$/i, '')}.png`,
      filters: [{ name: 'Imagem PNG', extensions: ['png'] }],
    },
  );
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, bytes);
  return filePath;
});

/* ---------------------------------------------------------- atualizações */

ipcMain.handle('update:info', () => ({
  version: app.getVersion(),
  source: read().updateSource ?? '',
  packaged: app.isPackaged,
}));

ipcMain.handle('update:pickSource', async event => {
  const { canceled, filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(event.sender),
    { title: 'Pasta onde procurar atualizações', properties: ['openDirectory'] },
  );
  if (canceled || !filePaths[0]) return null;
  write({ updateSource: filePaths[0] });
  return filePaths[0];
});

ipcMain.handle('update:check', () => updater.check(read().updateSource));
ipcMain.handle('update:apply', () => updater.apply(read().updateSource));

/* ------------------------------------------------------------ exportação */

/** Folders the user picked for a video this session — the only places a sidecar may go. */
const exportDirs = new Set();

ipcMain.handle('export:pickOutput', async (event, suggested) => {
  const { canceled, filePath } = await dialog.showSaveDialog(
    BrowserWindow.fromWebContents(event.sender),
    {
      title: 'Exportar vídeo',
      defaultPath: suggested,
      filters: [{ name: 'Vídeo MP4', extensions: ['mp4'] }],
    },
  );
  if (canceled || !filePath) return null;
  exportDirs.add(path.dirname(filePath));
  return filePath;
});

// Captions and chapters written next to a finished video, named after it.
const SIDECARS = { srt: '.srt', chapters: ' - capitulos.txt' };

ipcMain.handle('export:sidecar', (event, { output, kind, text }) => {
  const suffix = SIDECARS[kind];
  if (!suffix || typeof text !== 'string' || text.length > TEXT_LIMIT) {
    throw new Error('Arquivo auxiliar inválido.');
  }
  const video = path.resolve(String(output));
  if (!/\.mp4$/i.test(video) || !exportDirs.has(path.dirname(video))) {
    throw new Error('Pasta de saída não escolhida nesta sessão.');
  }
  const target = video.replace(/\.mp4$/i, suffix);
  fs.writeFileSync(target, text, 'utf8');
  return target;
});

ipcMain.handle('export:tempPath', (event, name) => path.join(app.getPath('temp'), name));

ipcMain.handle('export:start', async (event, options) =>
  exporter.start({ ...options, ffmpegPath: await ffmpegPath() }),
);
ipcMain.handle('export:frame', (event, bytes) => exporter.frame(bytes));
ipcMain.handle('export:finish', () => exporter.finish());
ipcMain.handle('export:cancel', () => exporter.cancel());
ipcMain.handle('shell:reveal', (event, target) => shell.showItemInFolder(target));

/* ------------------------------------------------------------------ app */

app.whenReady().then(() => {
  protocol.handle('noir', async request => {
    const target = decodeURIComponent(new URL(request.url).pathname.replace(/^\//, ''));

    // Media needs byte ranges. Without a 206 the <audio> element cannot seek
    // past what it has already buffered, so on a long track every click on the
    // timeline drops back to the start — the file loads and plays fine, which
    // is what makes it look like a bug in the scrubber instead of in serving.
    const range = request.headers.get('Range');
    const match = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (match) {
      try {
        const size = (await fs.promises.stat(target)).size;
        const last = size - 1;
        const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        const end = match[1] && match[2] ? Math.min(Number(match[2]), last) : last;

        if (start > last || start > end) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${size}`, 'Access-Control-Allow-Origin': '*' },
          });
        }

        return new Response(Readable.toWeb(fs.createReadStream(target, { start, end })), {
          status: 206,
          headers: {
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Content-Length': String(end - start + 1),
            'Content-Type': mimeOf(target),
            'Access-Control-Allow-Origin': '*',
          },
        });
      } catch {
        // Fall through to the plain read, which reports the real error.
      }
    }

    const file = await net.fetch(pathToFileURL(target).toString(), { headers: request.headers });

    // The renderer loads these images with crossOrigin="anonymous"; without the
    // matching header the browser taints the export canvas and getImageData
    // fails on any project that uses a background image or a logo.
    const headers = new Headers(file.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Accept-Ranges', 'bytes');

    return new Response(file.body, {
      status: file.status,
      statusText: file.statusText,
      headers,
    });
  });
  createWindow();
});

app.on('window-all-closed', () => {
  exporter.cancel();
  cancelTranscription();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
