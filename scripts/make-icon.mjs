// Renders the icon in an Electron window and assembles build/icon.ico.
// Run once when the mark changes: node scripts/make-icon.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import electron from 'electron';
import { createServer } from 'vite';

const outDir = path.resolve('build/icons');
fs.mkdirSync(outDir, { recursive: true });

const server = await createServer({ server: { port: 5275, strictPort: true } });
await server.listen();

const child = spawn(electron, ['electron/main.mjs'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: `${server.resolvedUrls.local[0]}?icon=1`,
    NOIR_TOOLS: '1',
    NOIR_ICON_DIR: outDir,
  },
});

await new Promise(resolve => child.on('close', resolve));
await server.close();

/* ------------------------------------------------------------------- .ico */

const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes
  .map(size => ({ size, data: path.join(outDir, `icon-${size}.png`) }))
  .filter(i => fs.existsSync(i.data))
  .map(i => ({ size: i.size, png: fs.readFileSync(i.data) }));

if (images.length === 0) {
  console.error('Nenhum PNG foi gerado.');
  process.exit(1);
}

// ICO: 6-byte header, then a 16-byte entry per image, then the PNG payloads.
// Windows accepts PNG-in-ICO since Vista, so no BMP conversion is needed.
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);

const entries = Buffer.alloc(16 * images.length);
let offset = header.length + entries.length;

images.forEach((img, i) => {
  const at = i * 16;
  entries.writeUInt8(img.size >= 256 ? 0 : img.size, at);
  entries.writeUInt8(img.size >= 256 ? 0 : img.size, at + 1);
  entries.writeUInt8(0, at + 2);
  entries.writeUInt8(0, at + 3);
  entries.writeUInt16LE(1, at + 4);
  entries.writeUInt16LE(32, at + 6);
  entries.writeUInt32LE(img.png.length, at + 8);
  entries.writeUInt32LE(offset, at + 12);
  offset += img.png.length;
});

const ico = Buffer.concat([header, entries, ...images.map(i => i.png)]);
fs.writeFileSync('build/icon.ico', ico);
fs.copyFileSync(path.join(outDir, 'icon-256.png'), 'build/icon.png');

console.log(`build/icon.ico — ${images.length} tamanhos, ${(ico.length / 1024).toFixed(1)} KB`);
process.exit(0);
