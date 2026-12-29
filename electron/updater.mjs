// Updates the app from a folder you point at — a build output, a synced
// folder, a pen drive. No server, no account, nothing to publish.
//
// Two shapes, because the app ships in two:
//   installed : the new build's folder is copied over the install folder.
//   portable  : the new single .exe is copied next to the old one, and the old
//               one is deleted.
//
// Either way Windows locks the running executable, so the swap cannot happen
// from inside the app. It writes a small script that waits for this process to
// exit, does the work, and starts the app again.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

const MANIFEST = 'latest.json';

/** Compares "1.2.10" style versions. Returns >0 when `a` is newer. */
function compare(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

/**
 * The portable launcher unpacks itself into a temp folder, so app.getPath('exe')
 * points at the throwaway copy. These variables carry the real file.
 */
function portableFile() {
  return process.env.PORTABLE_EXECUTABLE_FILE || '';
}

export function check(source) {
  const current = app.getVersion();
  const portable = portableFile();
  const mode = portable ? 'portable' : 'installed';

  if (!app.isPackaged) return { status: 'dev', current, mode };
  if (!source) return { status: 'unset', current, mode };

  const manifest = path.join(source, MANIFEST);
  if (!fs.existsSync(manifest)) return { status: 'no-manifest', current, source, mode };

  let info;
  try {
    info = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  } catch {
    return { status: 'bad-manifest', current, source, mode };
  }
  if (!info?.version) return { status: 'bad-manifest', current, source, mode };

  if (compare(info.version, current) <= 0) {
    return { status: 'current', current, version: info.version, mode };
  }

  const base = { current, version: info.version, notes: info.notes, mode };

  if (mode === 'portable') {
    if (!info.portable) return { ...base, status: 'no-portable' };

    const payload = path.resolve(source, info.portable);
    if (!fs.existsSync(payload)) return { ...base, status: 'incomplete', payload };

    // Replacing a file with itself would leave nothing behind.
    if (path.resolve(payload).toLowerCase() === path.resolve(portable).toLowerCase()) {
      return { ...base, status: 'same-folder' };
    }

    return { ...base, status: 'available', payload, target: portable };
  }

  const payload = path.resolve(source, info.folder ?? 'win-unpacked');
  const exe = path.join(payload, path.basename(app.getPath('exe')));
  if (!fs.existsSync(exe)) return { ...base, status: 'incomplete', payload };

  // Copying a folder onto itself would destroy the install.
  const target = path.dirname(app.getPath('exe'));
  if (path.resolve(payload).toLowerCase() === target.toLowerCase()) {
    return { ...base, status: 'same-folder' };
  }

  return { ...base, status: 'available', payload, target };
}

/**
 * The script stays pure ASCII and reads every path from the environment.
 * cmd.exe parses .cmd files in the OEM codepage, so a single accent in a path
 * would otherwise arrive mangled — and this project lives under a folder with
 * an em dash in its name.
 */
function writeScript(script, body) {
  fs.writeFileSync(
    script,
    [
      '@echo off',
      'setlocal',
      ':wait',
      'tasklist /FI "PID eq %NOIR_PID%" /NH | find "%NOIR_PID%" >nul',
      'if not errorlevel 1 (',
      '  timeout /t 1 /nobreak >nul',
      '  goto wait',
      ')',
      ...body,
      'echo OK >>"%NOIR_LOG%"',
      'start "" "%NOIR_RUN%"',
      'del "%~f0"',
      '',
    ].join('\r\n'),
    'ascii',
  );
}

export function apply(source) {
  const found = check(source);
  if (found.status !== 'available') {
    throw new Error(`Nada para atualizar (${found.status}).`);
  }

  const temp = app.getPath('temp');
  const script = path.join(temp, 'noir-update.cmd');
  const log = path.join(temp, 'noir-update.log');

  const env = {
    ...process.env,
    NOIR_PID: String(process.pid),
    NOIR_SRC: found.payload,
    NOIR_LOG: log,
  };

  if (found.mode === 'portable') {
    // Land the new build beside the old one, then remove the old file. Copying
    // first means a failed copy leaves the working version untouched.
    const dir = path.dirname(found.target);
    const next = path.join(dir, path.basename(found.payload));

    env.NOIR_DST = next;
    env.NOIR_OLD = path.resolve(next).toLowerCase() === path.resolve(found.target).toLowerCase()
      ? ''
      : found.target;
    env.NOIR_RUN = next;

    writeScript(script, [
      'copy /Y "%NOIR_SRC%" "%NOIR_DST%" >>"%NOIR_LOG%" 2>&1',
      'if errorlevel 1 (',
      '  echo FALHOU: nao consegui copiar o novo executavel >>"%NOIR_LOG%"',
      '  exit /b 1',
      ')',
      'if not "%NOIR_OLD%"=="" del /F /Q "%NOIR_OLD%" >>"%NOIR_LOG%" 2>&1',
    ]);
  } else {
    env.NOIR_DST = found.target;
    env.NOIR_RUN = app.getPath('exe');

    // /E copies the tree without deleting files the new build no longer ships;
    // that is deliberate, so a bad manifest cannot empty the install folder.
    writeScript(script, [
      'robocopy "%NOIR_SRC%" "%NOIR_DST%" /E /R:3 /W:1 /NFL /NDL /NJH /NJS /NC /NS >>"%NOIR_LOG%" 2>&1',
      'if errorlevel 8 (',
      '  echo FALHOU: robocopy retornou %errorlevel% >>"%NOIR_LOG%"',
      '  exit /b 1',
      ')',
    ]);
  }

  spawn('cmd.exe', ['/c', script], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  }).unref();

  app.quit();
  return { version: found.version };
}
