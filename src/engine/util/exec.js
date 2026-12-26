/**
 * exec.js — run a shell command with a hard timeout and captured output.
 *
 * Felix runs *untrusted PR build/test scripts*, so every spawn is bounded by
 * a timeout and killed (process group) if it overruns. Output is captured and
 * truncated to keep memory + downstream token budgets sane.
 */

const path = require('path');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');

const MAX_CAPTURE = 200 * 1024; // 200 KB per stream, then truncate
const MAX_LINE = 64 * 1024;     // an unfinished line longer than this is dropped
const MAX_KEPT_LINES = 51;      // one more than test-count.js accepts, so it can say "too many"
const MAX_FAILURE_LINES = 600;  // per stream
const MAX_FAILURE_CHARS = 800;

/**
 * Watch one stream line by line for the lines somebody wants. A test runner prints its totals
 * LAST, and the capture above keeps only the FIRST 200 KB, so they have to be picked out as the
 * output arrives.
 */
function lineWatcher(offerLine) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let overlong = false;
  const offer = () => {
    const line = pending.replace(/\r$/, '');
    offerLine(overlong ? null : line); // null: too long to look at, but still a line to count
    pending = '';
    overlong = false;
  };
  const add = (text) => {
    if (!overlong) pending += text;
    if (pending.length > MAX_LINE) { pending = ''; overlong = true; }
  };
  return {
    write(buf) {
      const parts = decoder.write(buf).split('\n');
      for (let i = 0; i < parts.length - 1; i++) { add(parts[i]); offer(); }
      add(parts[parts.length - 1]);
    },
    end() {
      add(decoder.end());
      if (pending) offer();
    },
  };
}

/**
 * Run `command` (a shell string) in `cwd`.
 *
 * With `keepLine`, the result also has `keptLines`: the matching lines from anywhere in the
 * output, including past the capture limit. `keepFailure` does the same into `failureLines`, one
 * list per stream of `{ at, text }` with the line number, under its own limit so that many failures
 * cannot push the totals out. A list that reached the limit ends in `{ cut: true }`.
 *
 * @returns {Promise<{code:number|null, signal:string|null, stdout:string,
 *   stderr:string, combined:string, timedOut:boolean, durationMs:number, keptLines?:string[], failureLines?:object[][]}>}
 */
function run(command, { cwd = process.cwd(), env = process.env, timeoutMs = 120000, keepLine, keepFailure } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      // New process group so a timeout kill takes child processes with it.
      detached: process.platform !== 'win32',
    });

    const cap = (buf, isErr) => {
      const s = buf.toString();
      if (isErr) {
        if (stderr.length < MAX_CAPTURE) stderr += s;
      } else if (stdout.length < MAX_CAPTURE) {
        stdout += s;
      }
    };

    child.stdout.on('data', (d) => cap(d, false));
    child.stderr.on('data', (d) => cap(d, true));

    const kept = [];
    const failures = []; // one list per stream: the two arrive interleaved, and order matters here
    const watchers = keepLine || keepFailure ? [child.stdout, child.stderr].map((stream) => {
      const failed = [];
      failures.push(failed);
      let at = 0;
      const watcher = lineWatcher((line) => {
        at++;
        if (line === null) return;
        if (keepLine && kept.length < MAX_KEPT_LINES && keepLine(line)) kept.push(line.trim());
        if (keepFailure && failed.length <= MAX_FAILURE_LINES && keepFailure(line)) {
          failed.push(failed.length < MAX_FAILURE_LINES ? { at, text: line.trim().slice(0, MAX_FAILURE_CHARS) } : { cut: true });
        }
      });
      stream.on('data', (d) => watcher.write(d));
      return watcher;
    }) : [];

    let grace;
    // Stop listening. Something that outlived the kill can hold our pipes open, and then 'close'
    // never comes and Felix would wait for as long as it lives.
    const letGo = () => {
      child.stdout.destroy();
      child.stderr.destroy();
      finish(child.exitCode, child.signalCode);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      grace = setTimeout(letGo, 5000);
      try {
        if (process.platform !== 'win32' && child.pid) {
          process.kill(-child.pid, 'SIGKILL');
        } else if (child.exitCode !== null || child.signalCode !== null) {
          // The shell is gone, so its number may by now belong to somebody else's program. Do not aim
          // at it. What is left is a program the shell started, which there is no safe way to find.
          letGo();
        } else {
          // Windows has no process groups. Killing only the shell leaves the program it started
          // running and holding our pipes, so 'close' never comes and Felix waits for ever.
          const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
          execFile(taskkill, ['/pid', String(child.pid), '/T', '/F'], () => child.kill('SIGKILL'));
        }
      } catch (_) {
        /* already gone */
      }
    }, timeoutMs);

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      for (const watcher of watchers) watcher.end();
      const combined = (stdout + (stderr ? `\n${stderr}` : '')).trim();
      resolve({
        code,
        signal,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        combined,
        timedOut,
        durationMs: Date.now() - started,
        ...(keepLine ? { keptLines: kept } : {}),
        ...(keepFailure ? { failureLines: failures } : {}),
      });
    };

    child.on('error', (e) => {
      stderr += `\n${e.message}`;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/** Last N chars of a string, with a leading marker if truncated. */
function tail(str, n = 4000) {
  if (!str) return '';
  if (str.length <= n) return str;
  return `…(truncated ${str.length - n} chars)…\n${str.slice(-n)}`;
}

module.exports = { run, tail, MAX_CAPTURE };
