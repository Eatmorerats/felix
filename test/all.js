#!/usr/bin/env node
/**
 * all.js — `npm test`: every test, in groups that run at the same time.
 *
 * Most of the suite's time goes on starting git over and over, which costs far more on Windows
 * than on Linux, so waiting side by side is several times quicker there (about 2.5 minutes down
 * to one). `node test/run.js` still runs everything in one go when you want plain output.
 *
 * Splitting a suite adds a way for tests to vanish without anyone noticing, so the groups must
 * add up: each one reports how many tests the file DEFINES, and the number that ran has to match.
 */

const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

/** Did the groups pass, and did they run every test between them? Returns { passed, failed, problems }. */
function tally(groups) {
  const problems = [];
  const totals = { passed: 0, failed: 0 };
  const defined = new Set();
  for (const g of groups) {
    const m = String(g.out).match(/\n(\d+) passed, (\d+) failed, (\d+) defined\s*$/);
    if (!m) { problems.push(`group ${g.name} stopped before it finished (exit ${g.code})`); continue; }
    totals.passed += Number(m[1]);
    totals.failed += Number(m[2]);
    defined.add(Number(m[3]));
    if (Number(m[2]) || g.code !== 0) problems.push(`group ${g.name} failed (${m[2]} failed, exit ${g.code})`);
  }
  if (defined.size > 1) problems.push(`the groups disagree on how many tests there are (${[...defined].join(', ')})`);
  const want = [...defined][0];
  const ran = totals.passed + totals.failed;
  if (!problems.length && ran !== want) problems.push(`${ran} tests ran, but the file defines ${want}`);
  return { ...totals, problems };
}

function start(name, script, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, script)], { env: { ...process.env, ...env } });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => chunks.push(d));
    child.on('error', (e) => resolve({ name, code: null, out: `${Buffer.concat(chunks)}\n${e.message}` }));
    child.on('close', (code) => resolve({ name, code, out: Buffer.concat(chunks).toString() }));
  });
}

async function main() {
  const n = Math.min(4, os.availableParallelism());
  const [golden, ...groups] = await Promise.all([
    start('golden judge', 'golden-judge.js'),
    ...Array.from({ length: n }, (_, i) => start(`${i + 1}/${n}`, 'run.js', { FELIX_TEST_GROUP: `${i + 1}/${n}` })),
  ]);
  for (const g of [...groups, golden]) console.log(`\n── ${g.name} ${'─'.repeat(40)}\n${g.out.trimEnd()}`);
  const t = tally(groups);
  if (golden.code !== 0) t.problems.push(`the golden judge failed (exit ${golden.code})`);
  console.log(`\n${t.passed} passed, ${t.failed} failed, in ${n} groups, plus the golden judge`);
  for (const p of t.problems) console.error(`❌ ${p}`);
  process.exitCode = t.problems.length ? 1 : 0;
}

if (require.main === module) main();
module.exports = { tally };
