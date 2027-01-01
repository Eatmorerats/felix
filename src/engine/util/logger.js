/**
 * logger.js — consistent [FELIX] console output.
 *
 * Uses a simple [TAG] prefix convention.
 * Levels are plain console methods; no external logging dependency.
 */

const PREFIX = '[FELIX]';

// With --json, stdout belongs to the JSON alone, so a script can parse all of it.
let out = (...args) => console.log(...args);

function ts() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

const logger = {
  info(msg, ...rest) {
    out(`${PREFIX} ${msg}`, ...rest);
  },
  step(n, msg) {
    out(`${PREFIX} (${n}) ${msg}`);
  },
  ok(msg, ...rest) {
    out(`${PREFIX} [OK] ${msg}`, ...rest);
  },
  warn(msg, ...rest) {
    out(`${PREFIX} [!!] ${msg}`, ...rest);
  },
  err(msg, ...rest) {
    console.error(`${PREFIX} [ERR] ${msg}`, ...rest);
  },
  debug(msg, ...rest) {
    if (process.env.FELIX_DEBUG === 'true') {
      out(`${PREFIX} [dbg ${ts()}] ${msg}`, ...rest);
    }
  },
  /** Send everything to stderr from here on. */
  toStderr() { out = (...args) => console.error(...args); },
};

module.exports = { logger };
