/**
 * worktree.js — delete a git worktree without ever deleting anything outside it.
 *
 * On Windows `git worktree remove --force` walks INTO a folder link (a junction) and empties the
 * folder it points at. Checked with git 2.53. Installs make such links (`"file:../other"`, `npm
 * link`), and a pull request's code can make one to anywhere, so cleaning up a sandbox could wipe
 * a folder on the owner's PC.
 *
 * Node's rm removes the link itself, except that on Windows, when it is not allowed to, it too
 * goes on to empty the folder behind it. So every link is taken out first, one by one, and if one
 * will not go, nothing more is deleted. Git is only asked to forget a worktree that is gone.
 */

const fs = require('fs');
const path = require('path');
const { run } = require('./exec');

const TRIES = 5;
const RETRY = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'EMFILE', 'ENFILE']);

/** Remove every link under `dir`, never looking behind one. Throws if one cannot be removed. */
async function dropLinks(dir) {
  const todo = [dir];
  while (todo.length) {
    const at = todo.pop();
    for (const entry of await fs.promises.readdir(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isSymbolicLink()) await fs.promises.unlink(full);
      else if (entry.isDirectory()) todo.push(full);
    }
  }
}

/** Is there a real folder here, as opposed to nothing, a file or a link? */
async function isFolder(dir) {
  try { return (await fs.promises.lstat(dir)).isDirectory(); } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

async function removeFolder(dir) {
  for (let attempt = 1; ; attempt++) {
    try {
      if (await isFolder(dir)) await dropLinks(dir);
      // No maxRetries: Node retries at every level of the folder, so a program still sitting a few
      // levels down made it wait for minutes. Retrying the whole thing here is bounded.
      await fs.promises.rm(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      if (attempt >= TRIES || !(RETRY.has(e.code) || e.code === 'ENOENT')) throw e;
      await new Promise((r) => { setTimeout(r, 200 * attempt); });
    }
  }
}

/**
 * @param {string} o.dir       the worktree. Fine if it does not exist.
 * @param {string} o.repoPath  the repo it belongs to
 * @param {object} o.env       a clean env: git may run the repo's hooks
 * @throws when the folder could not be deleted, in which case git is NOT asked to finish the job,
 *         or when it is back again afterwards.
 */
async function removeWorktree({ dir, repoPath, env, run: runFn = run }) {
  await removeFolder(dir);
  // No --force. Git forgets a missing worktree without it, and refuses if something left running
  // has just put the folder back, instead of deleting through whatever is in it.
  await runFn(`git worktree remove "${dir}" || true`, { cwd: repoPath, env, timeoutMs: 60000 });
  // What git says is not checked, since it also complains about a folder it never knew. This is.
  if (await isFolder(dir)) throw new Error(`something still running put ${dir} back`);
}

module.exports = { removeWorktree };
