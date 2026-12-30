import { spawn } from 'node:child_process';

const running = new Set();
const kill = child => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } };
export const killAll = () => running.forEach(kill);

// Runs a program in its own process group, so a timeout or Ctrl-C also ends whatever it started.
export function run(cmd, args, { cwd, input = '', env, minutes = 10, shell = false, onLine } = {}) {
  return new Promise(resolve => {
    // The code under test gets neither the token nor the files through which a job reports its result.
    // NODE_TEST_CONTEXT would make a test run that we start believe it is part of another one.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PROOF_|NODE_TEST_CONTEXT$|GITHUB_(OUTPUT|ENV|PATH|STEP_SUMMARY|STATE)$)/.test(k)));
    const child = spawn(cmd, args, { cwd, shell, detached: true, env: { ...inherited, ...env } });
    let out = '', err = '', rest = '', timedOut = false;
    running.add(child);
    const timer = setTimeout(() => { timedOut = true; kill(child); }, minutes * 60e3);
    const done = code => { clearTimeout(timer); running.delete(child); if (rest && onLine) onLine(rest); resolve({ code: timedOut ? 124 : code ?? 1, out, err, timedOut }); };
    child.stdout.setEncoding('utf8').on('data', d => {
      out += d;
      if (!onLine) return;
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      lines.forEach(l => onLine(l));
    });
    child.stderr.setEncoding('utf8').on('data', d => { err += d; });
    child.stdin.on('error', () => {});
    child.on('error', e => { err += e.message; done(127); });
    child.on('close', done);
    child.stdin.end(input);
  });
}

export async function must(cmd, args, opts) {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new Error(`${cmd} ${args.filter((a, i) => a !== '-c' && args[i - 1] !== '-c').slice(0, 3).join(' ')} failed: ${(r.err || r.out).trim().slice(-600)}`);
  return r.out.trim();
}

export const tail = (text, n = 4000) => (text.length > n ? '…' + text.slice(-n) : text).trim();
