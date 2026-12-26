/**
 * break-file.js — the same file, made to fail on purpose.
 *
 * WHY. "The tests passed" means something only if these files were run at all. Tests often run a
 * compiled copy, or a command that does no more than check the grammar. So before Felix believes a
 * pass, it breaks the file and checks that the run now fails.
 *
 * Where the language allows it the break is an error when the file RUNS, not a mistake in its
 * grammar, because a command that only compiles would notice bad grammar without testing anything.
 */

const path = require('path');

const WHY = 'Felix broke this file on purpose';

/** Put a line in after the first lines that have to stay first. */
function after(text, first, line) {
  const head = (text.match(first) || [''])[0];
  return `${head}${head && !head.endsWith('\n') ? '\n' : ''}${line}\n${text.slice(head.length)}`;
}

const JS = (text) => after(text, /^#!.*(\r?\n|$)/, `throw new Error('${WHY}');`);
const LANGUAGES = {
  js: JS, mjs: JS, cjs: JS, jsx: JS, ts: JS, mts: JS, cts: JS, tsx: JS,
  // Python insists that `from __future__` comes before any code.
  py: (text) => {
    const future = [...text.matchAll(/^from __future__ import [^(\n]*(\r?\n|$)/gm)].pop();
    if (!future) return after(text, /^(#.*(\r?\n|$))+/, `raise Exception('${WHY}')`);
    const at = future.index + future[0].length;
    return `${text.slice(0, at)}${future[0].endsWith('\n') ? '' : '\n'}raise Exception('${WHY}')\n${text.slice(at)}`;
  },
  go: (text) => `${text}\nfunc init() { panic("${WHY}") }\n`,
  rs: (text) => `${text}\n#[test]\nfn felix_broke_this_on_purpose() { panic!("${WHY}") }\n`,
  rb: (text) => after(text, /^(#.*(\r?\n|$))+/, `raise '${WHY}'`),
  sh: (text) => after(text, /^#!.*(\r?\n|$)/, 'exit 1'),
  // A snapshot file that will not load is quietly written again, so change what each one says.
  snap: (text) => (/\] = `/.test(text) ? text.replace(/\] = `/g, `] = \`${WHY} `) : null),
};

/** The broken text. Data files, and languages not listed, become text that nothing can read. */
function breakFile(file, data) {
  const make = LANGUAGES[path.posix.extname(file).slice(1).toLowerCase()];
  return Buffer.from((make && make(data.toString('utf8'))) || `{[( ${WHY}\n`);
}

// Nothing a test can fail on, as a rule, so never broken and never held against a pass.
const PROSE = /\.(mdx?|txt|rst|png|jpe?g|gif|svg|ico|webp|avif|bmp|tiff?)$/i;
// What tests read rather than run. Anything not listed here counts as test code.
const DATA = /\.(jsonc?|json5|jsonl|ndjson|ya?ml|csv|tsv|snap|xml|html?|toml|ini|cfg|env|lock|log|pdf|xlsx?|docx?|zip|gz|bin|dat|golden)$/i;

module.exports = { breakFile, PROSE, DATA };
