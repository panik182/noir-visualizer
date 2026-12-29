import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

const file = () => path.join(app.getPath('userData'), 'settings.json');

export function read() {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    return {};
  }
}

export function write(patch) {
  const next = { ...read(), ...patch };
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 2));
  return next;
}
