// Starts Vite in-process, then launches Electron pointing at it.
import { spawn } from 'node:child_process';
import electron from 'electron';
import { createServer } from 'vite';

const server = await createServer({ server: { port: 5273, strictPort: true } });
await server.listen();

const url = server.resolvedUrls.local[0];
console.log(`vite: ${url}`);

const child = spawn(electron, ['electron/main.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
});

child.on('close', async () => {
  await server.close();
  process.exit(0);
});
