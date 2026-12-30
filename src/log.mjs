import { appendFileSync, existsSync, readFileSync, mkdirSync, openSync, writeSync, closeSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// An append-only file of JSON lines. Nothing is ever rewritten.
export class Log {
  constructor(dir) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'events.jsonl');
    // A crash can leave half a line. Close it, so the next event starts on a line of its own.
    if (existsSync(this.file)) {
      const text = readFileSync(this.file, 'utf8');
      if (text && !text.endsWith('\n')) appendFileSync(this.file, '\n');
    }
  }
  append(type, data = {}) {
    const event = { at: new Date().toISOString(), type, ...data };
    appendFileSync(this.file, JSON.stringify(event) + '\n');
    return event;
  }
  read() { return existsSync(this.file) ? parse(readFileSync(this.file, 'utf8')) : []; }
}

export function parse(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch { /* the half line of a crash */ }
  }
  return out;
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export function controllerAlive(dir) {
  try { return alive(Number(readFileSync(join(dir, 'controller.pid'), 'utf8'))); } catch { return false; }
}

// One controller per repository. A lock left behind by a dead process is taken over.
export function takeLock(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'controller.pid');
  if (existsSync(file)) {
    if (controllerAlive(dir)) throw new Error('A controller is already running for this repository.');
    rmSync(file, { force: true });
  }
  const fd = openSync(file, 'wx');
  writeSync(fd, String(process.pid));
  closeSync(fd);
  return () => rmSync(file, { force: true });
}
