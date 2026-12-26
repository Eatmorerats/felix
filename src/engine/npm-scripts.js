/**
 * npm-scripts.js — which package.json scripts a command ends up running.
 *
 * WHY. "npm run unit" is not itself a test command, it points at one. A pull request that leaves the
 * command alone and rewrites the script has changed how the tests run just the same.
 */

const RUNNER = /(^|[\\/])(npm|pnpm|yarn)(\.cmd)?$/;
const SHORT = { t: 'test', tst: 'test' };
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** The scripts one command line names, through npm, pnpm or yarn, with or without "run". */
function named(cmd, scripts) {
  const found = [];
  for (const part of String(cmd || '').replace(/["']/g, ' ').split(/&&|\|\||[;&|\n()]/)) {
    const words = part.trim().split(/\s+/);
    const at = words.findIndex((w) => RUNNER.test(w));
    if (at < 0) continue;
    // Any word that is a script counts, because "-w pkg test" and "--silent test" look alike from here.
    for (const w of words.slice(at + 1)) {
      if (w === '--') break;
      const name = own(SHORT, w) && !own(scripts, w) ? SHORT[w] : w;
      if (own(scripts, name)) found.push(name);
    }
  }
  return found;
}

/** Every script those commands reach, following scripts that call scripts, and the pre and post ones. */
function reached(cmds, scripts) {
  const all = new Set();
  const todo = cmds.flatMap((cmd) => named(cmd, scripts));
  while (todo.length) {
    const name = todo.pop();
    if (all.has(name)) continue;
    all.add(name);
    for (const n of [`pre${name}`, name, `post${name}`]) {
      if (!own(scripts, n)) continue;
      all.add(n);
      todo.push(...named(scripts[n], scripts));
    }
  }
  return all;
}

/**
 * Does running `cmds` do something else now? True when a script they reach changed or went, or has a
 * new pre or post script. Any other script, and any other new one, is not a change to the tests.
 */
function reachedScriptChanged(cmds, before = {}, after = {}) {
  const differs = (n) => (own(before, n) ? before[n] : null) !== (own(after, n) ? after[n] : null);
  return [...reached(cmds, before)].some((n) => [n, `pre${n}`, `post${n}`].some(differs));
}

module.exports = { reached, reachedScriptChanged };
