// Builds the app and writes the manifest the in-app updater reads.
//   node scripts/release.mjs ["notas da versão"]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const notes = process.argv[2] ?? '';

// Shipped inside the app. Not in git (99 MB): see DESENVOLVIMENTO.md.
if (!fs.existsSync('vendor/ffmpeg/ffmpeg.exe')) {
  console.error('Falta vendor/ffmpeg/ffmpeg.exe — sem ele o app sai sem FFmpeg.');
  process.exit(1);
}

const run = (cmd, args) =>
  execFileSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });

console.log(`\n== Noir Visualizer ${pkg.version} ==\n`);

run('npx', ['tsc', '-b', '--noEmit']);
run('npx', ['vite', 'build']);
run('npx', ['electron-builder', '--win', '--publish', 'never']);

const unpacked = path.resolve('release/win-unpacked');
if (!fs.existsSync(unpacked)) {
  console.error('electron-builder não produziu release/win-unpacked.');
  process.exit(1);
}

// The updater reads this next to the builds it points at. Both shapes are
// listed: an install updates from the folder, a portable copy from the .exe.
const portable = fs
  .readdirSync('release')
  .find(f => f.endsWith('-portable.exe') && f.includes(pkg.version));

if (!portable) {
  console.error('Nenhum .exe portátil desta versão em release/ — o manifesto ficaria incompleto.');
  process.exit(1);
}

fs.writeFileSync(
  path.join('release', 'latest.json'),
  `${JSON.stringify(
    {
      version: pkg.version,
      folder: 'win-unpacked',
      portable,
      notes,
      date: new Date().toISOString(),
    },
    null,
    2,
  )}\n`,
);

const size = fs
  .readdirSync(unpacked, { recursive: true })
  .map(f => path.join(unpacked, f))
  .filter(f => fs.statSync(f).isFile())
  .reduce((n, f) => n + fs.statSync(f).size, 0);

console.log(`\npasta portátil : ${unpacked}  (${(size / 1024 / 1024).toFixed(0)} MB)`);
for (const f of fs.readdirSync('release')) {
  if (f.endsWith('.exe')) {
    const bytes = fs.statSync(path.join('release', f)).size;
    console.log(`exe único      : release/${f}  (${(bytes / 1024 / 1024).toFixed(0)} MB)`);
  }
}
console.log(`manifesto      : release/latest.json  (versão ${pkg.version})`);
