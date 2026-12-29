import { execFile } from 'node:child_process';

const FALLBACK = [
  'Arial',
  'Bahnschrift',
  'Calibri',
  'Cambria',
  'Candara',
  'Consolas',
  'Constantia',
  'Corbel',
  'Franklin Gothic Medium',
  'Georgia',
  'Impact',
  'Segoe UI',
  'Tahoma',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
];

// Style words that name a face, not the family it belongs to. Windows reports
// these in the system language, so the Portuguese spellings are here too.
const STYLES = new RegExp(
  '\\s+(' +
    'thin|extra ?light|ultra ?light|light|regular|normal|book|medium|' +
    'demi ?bold|semi ?bold|bold|extra ?bold|ultra ?bold|black|heavy|' +
    'italic|oblique|condensed|narrow|expanded|' +
    'fino|leve|claro|regular|normal|médio|medio|' +
    'semi ?negrito|seminegrito|negrito|extra ?negrito|preto|' +
    'itálico|italico|obliquo|oblíquo|condensado|estreito|expandido' +
    ')$',
  'i',
);

function familyOf(registryName) {
  let name = registryName.replace(/\s*\((TrueType|OpenType|VGA res|All res)\)\s*$/i, '').trim();
  // Some entries list several faces: "Arial Bold & Arial Bold Italic".
  name = name.split('&')[0].trim();
  // A few foundries prefix names with a dingbat so they sort to the top.
  name = name.replace(/^[^\p{L}\p{N}]+/u, '').trim();

  let previous;
  do {
    previous = name;
    name = name.replace(STYLES, '').trim();
  } while (name !== previous);
  return name;
}

// `reg query` writes in the console codepage, which mangles any name outside
// it. PowerShell can be told to emit UTF-8, so it is worth the slower start.
const SCRIPT = `[Console]::OutputEncoding=[Text.Encoding]::UTF8
foreach ($root in 'HKLM:','HKCU:') {
  $key = Join-Path $root 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'
  if (Test-Path $key) { (Get-Item $key).GetValueNames() }
}`;

function queryRegistry() {
  return new Promise(resolve => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', SCRIPT],
      { timeout: 15000, maxBuffer: 8 << 20, windowsHide: true, encoding: 'utf8' },
      (err, stdout) => resolve(err ? '' : stdout),
    );
  });
}

/**
 * Font families installed on this machine. The renderer still checks that each
 * one actually renders before offering it — registry names do not always match
 * what the font engine calls the family.
 */
export async function listFonts() {
  if (process.platform !== 'win32') return FALLBACK;

  const families = new Set(FALLBACK);

  for (const line of (await queryRegistry()).split('\n')) {
    const entry = line.replace(/\r$/, '').trim();
    if (!entry) continue;
    const family = familyOf(entry);
    // "@Family" are the vertical variants of CJK fonts; nothing to offer here.
    if (family.length > 1 && !family.startsWith('@')) families.add(family);
  }

  return [...families].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}
