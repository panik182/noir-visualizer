// Runs the render benchmark in a real Electron window and prints the table.
// `npm run bench -- Y E` runs only the checks with those letters.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { createServer } from 'vite';

// The tainted-canvas check needs a real image on disk, loaded the same way the
// app loads a backdrop.
const testImage = path.join(os.tmpdir(), 'noir-bench-image.png');
fs.copyFileSync('build/icons/icon-256.png', testImage);

const server = await createServer({ server: { port: 5274, strictPort: true } });
await server.listen();

const child = spawn(electron, ['electron/main.mjs'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: `${server.resolvedUrls.local[0]}?bench=${encodeURIComponent(process.argv.slice(2).join(',') || '1')}`,
    NOIR_BENCH: '1',
  },
});

child.on('close', async () => {
  await server.close();
  process.exit(0);
});
