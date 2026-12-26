/**
 * swap.js — put a file in the sandbox for a moment, then put back what was there.
 *
 * WHY THIS IS NOT fs.writeFileSync. Felix writes here AFTER the pull request's code has run, from
 * the host, while that code may have run inside a container that could only reach the sandbox. A
 * symbolic link left where Felix is about to write would send the write wherever it points, so a
 * plain write is a way out of the jail. The same goes for a linked folder on the way there, and
 * for a hard link, whose other name can be a file outside.
 *
 * So nothing is ever written THROUGH anything: every folder on the way must be a real folder, the
 * old file is unlinked, and the new one is created with 'wx', which refuses an existing name.
 *
 * Honest limit: the checks and the write are separate steps. A process the pull request left
 * running could swap a folder between them, and Node has no openat() to close that gap. So the
 * callers must not write at all once a container may have outlived its step (see after-tests.js).
 */

const fs = require('fs');
const path = require('path');

const RETRY_MS = 1000;
const MAX_KEEP_BYTES = 64 * 1024 * 1024; // what we will hold in memory to put back, all files together

/**
 * Windows refuses a write for a moment while a virus scanner, or a process that is just ending, has the
 * file open. So try again for about a second. `until` is shared by all the files of one call.
 */
function patiently(until, fn) {
  for (;;) {
    try { return fn(); } catch (e) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || Date.now() >= until) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** Refused, or could not be done. The caller reports it as "did not run", never as a result. */
class SwapError extends Error {}

const refuse = (rel, why) => { throw new SwapError(`${JSON.stringify(String(rel))}: ${why}`); };

function lstat(abs) {
  try { return fs.lstatSync(abs); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * Every write gets its own whole second, later than the last. Python and make decide whether a
 * file changed by its time in seconds, so two writes in one second would test the earlier text.
 */
let stamp = 0;
function nextStamp() {
  stamp = Math.max(Math.ceil(Date.now() / 1000), stamp + 1);
  return stamp;
}

/** The parts of a path from git, or a refusal. Git always uses forward slashes. */
function partsOf(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) refuse(rel, 'not a file path');
  if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel)) refuse(rel, 'an absolute path');
  const parts = rel.split('/');
  for (const p of parts) {
    if (p === '' || p === '.' || p === '..') refuse(rel, 'not a plain path inside the sandbox');
    if (/^(\.git|git~\d+)$/i.test(p)) refuse(rel, "git's own files");
    // Windows reads these as a separator, a drive or stream, and nothing at all.
    if (process.platform === 'win32' && /[\\:]|[. ]$/.test(p)) refuse(rel, 'not a plain name on Windows');
  }
  return parts;
}

/**
 * @param {string} rootDir  the sandbox. Nothing outside it is ever written or removed.
 * @param {number} [maxKeep]  bytes held at once; one file more than that is refused
 * @returns {{read:Function, put:Function, restore:Function}} all three throw SwapError
 */
function createSwap(rootDir, maxKeep = MAX_KEEP_BYTES) {
  const root = path.resolve(rootDir); // not realpath: were the root itself now a link, that would follow it
  const undo = [];
  let kept = 0;

  /** The full path, once every folder above it is proved real. Null when one is missing. */
  function locate(rel, { make = false, note = () => {} } = {}) {
    const parts = partsOf(rel);
    let at = root;
    const realFolder = (st) => {
      // Node reports a Windows junction as a symbolic link too.
      if (st.isSymbolicLink() || !st.isDirectory()) refuse(rel, 'a folder on the way is a link, or not a folder');
    };
    realFolder(fs.lstatSync(at));
    for (let i = 0; i < parts.length - 1; i++) {
      at = path.join(at, parts[i]);
      const st = lstat(at);
      if (st) { realFolder(st); continue; }
      if (!make) return null;
      fs.mkdirSync(at);
      note(parts.slice(0, i + 1).join('/'));
    }
    return path.join(at, parts[parts.length - 1]);
  }

  /** What is at a path now, held in memory. */
  function look(rel, abs) {
    const st = lstat(abs);
    if (!st) return { kind: 'none' };
    if (st.isSymbolicLink()) return { kind: 'link', target: fs.readlinkSync(abs) };
    if (!st.isFile()) refuse(rel, 'not an ordinary file');
    if (st.size + kept > maxKeep) refuse(rel, 'too large to put back');
    // NOFOLLOW and NONBLOCK do not exist on Windows; elsewhere they stop a file that turned into
    // a link or a pipe since the line above.
    const c = fs.constants;
    const fd = fs.openSync(abs, c.O_RDONLY | (c.O_NOFOLLOW || 0) | (c.O_NONBLOCK || 0));
    try {
      if (!fs.fstatSync(fd).isFile()) refuse(rel, 'not an ordinary file');
      return { kind: 'file', data: fs.readFileSync(fd), mode: st.mode & 0o777 };
    } finally { fs.closeSync(fd); }
  }

  /** Remove the NAME. A link goes, never what it points at. */
  function clear(rel, abs) {
    const st = lstat(abs);
    if (!st) return;
    if (st.isDirectory()) refuse(rel, 'a folder is there');
    fs.unlinkSync(abs);
  }

  function create(abs, data, mode, until) {
    const fd = patiently(until, () => fs.openSync(abs, 'wx', mode));
    try {
      fs.writeFileSync(fd, data);
      fs.fchmodSync(fd, mode); // the umask may have narrowed it
      const t = nextStamp();
      fs.futimesSync(fd, t, t);
    } finally { fs.closeSync(fd); }
  }

  function linkBack(abs, target) {
    // Windows needs to be told what kind of link it was. A folder link made here is a junction,
    // the kind that needs no special rights.
    let type = 'file';
    if (process.platform === 'win32') {
      try { if (fs.statSync(path.resolve(path.dirname(abs), target)).isDirectory()) type = 'junction'; } catch { /* dangling */ }
    }
    fs.symlinkSync(target, abs, type);
  }

  /** Turn any file-system error into a SwapError, so callers have one thing to catch. */
  const guarded = (rel, fn) => {
    try { return fn(); } catch (e) {
      if (e instanceof SwapError) throw e;
      return refuse(rel, e.code || e.message);
    }
  };

  /** The bytes of an ordinary file, or null when there is none there. Never follows a link. */
  function read(rel) {
    return guarded(rel, () => {
      const abs = locate(rel);
      const was = abs ? look(rel, abs) : { kind: 'none' };
      if (was.kind === 'link') refuse(rel, 'a link');
      return was.kind === 'file' ? was.data : null;
    });
  }

  /**
   * Make `rel` hold `data`, or be absent when `data` is null. `mode` is used only when there was
   * no file there to copy it from.
   */
  function put(rel, data, mode = 0o644) {
    guarded(rel, () => {
      const abs = locate(rel, { make: data !== null, note: (folder) => undo.push({ folder }) });
      if (!abs) return;
      const was = look(rel, abs);
      if (was.kind === 'none' && data === null) return;
      if (was.data) kept += was.data.length;
      undo.push({ rel, was }); // before anything changes, so a failure below is still undone
      const until = Date.now() + RETRY_MS;
      patiently(until, () => clear(rel, abs));
      if (data !== null) create(abs, data, was.kind === 'file' ? was.mode : mode, until);
    });
  }

  /**
   * Put everything back, newest first. Safe to call twice. The paths are checked again, because
   * the tests that ran in between belong to the pull request. One that cannot be put back does
   * not stop the rest, and is thrown at the end.
   */
  function restore() {
    const failed = [];
    const until = Date.now() + RETRY_MS;
    while (undo.length) {
      const { rel, was, folder } = undo.pop();
      if (was && was.data) kept -= was.data.length;
      try {
        if (folder) {
          const abs = locate(folder);
          try { if (abs) fs.rmdirSync(abs); } catch { /* the tests left something in it */ }
          continue;
        }
        const abs = locate(rel, { make: was.kind !== 'none' });
        if (!abs) continue;
        patiently(until, () => clear(rel, abs));
        if (was.kind === 'file') create(abs, was.data, was.mode, until);
        if (was.kind === 'link') patiently(until, () => linkBack(abs, was.target));
      } catch (e) { failed.push(e.message); }
    }
    if (failed.length) throw new SwapError(`could not put back ${failed.length} file(s): ${failed.slice(0, 3).join('; ')}`);
  }

  return { read, put, restore };
}

module.exports = { createSwap, SwapError };
