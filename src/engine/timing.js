/**
 * timing.js — where a run's minutes went.
 *
 * WHY. A run takes minutes and the comment used to give only a total in milliseconds, so nobody
 * could say which step was worth speeding up. Information only: nothing here reaches the verdict,
 * the gate or the judge.
 *
 * The labels are a fixed vocabulary in our own words. Never PR or config text, because the line
 * built from them sits in the part of the comment people read and trust.
 */

const LABELS = Object.freeze({
  secrets: 'the secrets scan',
  install: 'the dependency install',
  preTest: 'the test setup step',
  build: 'the build',
  test: "the project's own tests",
  crap: 'the complexity check',
  deps: 'the dependency-direction check',
  drive: 'starting and checking the app',
  lint: 'the lint check',
  typecheck: 'the type check',
  testOne: 're-running the changed test files',
  oldTests: 'running the old tests',
  plantedBugs: 'the planted-bugs check',
  sandbox: 'preparing the test copy',
  judge: 'the AI judge',
});

function createClock({ now = Date.now } = {}) {
  const spent = new Map();
  return {
    /** Run `fn` and record how long it took, also when it throws. One label accumulates. */
    async time(label, fn) {
      const started = now();
      try {
        return await fn();
      } finally {
        spent.set(label, (spent.get(label) || 0) + (now() - started));
      }
    },
    entries() {
      return [...spent].map(([label, ms]) => ({ label, ms }));
    },
  };
}

/** Rounded to whole seconds FIRST, then split, so 59.6 s is "1 min" and never "60 s". */
function duration(ms) {
  if (ms < 1000) return 'under 1 s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 60)} min`;
}

function timeLine({ entries, totalMs } = {}) {
  if (!Array.isArray(entries) || !entries.length) return null;
  if (!Number.isFinite(totalMs) || totalMs <= 0) return null;
  const slowest = entries.reduce((a, b) => (b.ms > a.ms ? b : a));
  const share = Math.round(Math.min(100, Math.max(0, (slowest.ms / totalMs) * 100)));
  return `${duration(totalMs)} in total. Slowest: ${slowest.label}, ${duration(slowest.ms)} `
    + `(${share ? `${share}%` : 'under 1%'}).`;
}

module.exports = { LABELS, createClock, duration, timeLine };
