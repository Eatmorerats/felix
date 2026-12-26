/**
 * drill-project.js — the throwaway project the planted-bug drill breaks on purpose.
 *
 * Small money maths with known right answers, because maths leaves no room for opinion: a planted
 * bug either changes an answer or it does not, and the drill can prove which before it blames
 * Felix for missing it. Every number is made up. No real client, rate table or project is here.
 *
 * Tests are DATA (`CHECKS`), so the drill can delete one, skip one, loosen one or rewrite its
 * expected answer exactly the way a careless or lazy change would.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function roundCents(x) {
  return Math.round((x + Number.EPSILON) * 100) / 100;
}

function salesTax(amount) {
  return roundCents(amount * 0.13);
}

function overtimePay(hours, rate) {
  const regular = Math.min(hours, 44);
  const extra = Math.max(hours - 44, 0);
  return roundCents(regular * rate + extra * rate * 1.5);
}

function bracketTax(income) {
  if (income <= 50000) return roundCents(income * 0.15);
  if (income <= 100000) return roundCents(7500 + (income - 50000) * 0.2);
  return roundCents(17500 + (income - 100000) * 0.26);
}

function loanPayment(principal, yearlyRate, months) {
  const r = yearlyRate / 12;
  if (r === 0) return roundCents(principal / months);
  const growth = Math.pow(1 + r, months);
  return roundCents(principal * r * growth / (growth - 1));
}

function splitCents(totalCents, people) {
  const base = Math.floor(totalCents / people);
  const left = totalCents % people;
  return Array.from({ length: people }, (_, i) => (i < left ? base + 1 : base));
}

function vacationPay(gross, years) {
  const rate = years >= 5 ? 0.06 : 0.04;
  return roundCents(gross * rate);
}

function prorate(amount, daysWorked, daysInPeriod) {
  if (daysInPeriod <= 0) return 0;
  const days = Math.min(daysWorked, daysInPeriod);
  return roundCents(amount * days / daysInPeriod);
}

function compound(principal, yearlyRate, years, perYear) {
  const n = perYear * years;
  return roundCents(principal * Math.pow(1 + yearlyRate / perYear, n));
}

function netPay(gross, deductions) {
  const total = deductions.reduce((sum, d) => sum + d, 0);
  const net = gross - total;
  return net > 0 ? roundCents(net) : 0;
}

/** What each function promises, and how to make up inputs for it (`r` is the drill's dice). */
const FUNCS = {
  roundCents: { fn: roundCents, args: (r) => [r.num(0, 5000, 4)], says: 'roundCents(x) rounds to the nearest cent, with half a cent going up.' },
  salesTax: { fn: salesTax, args: (r) => [r.num(0, 5000, 2)], says: 'salesTax(amount) is 13% of the amount, rounded to the cent.' },
  overtimePay: { fn: overtimePay, args: (r) => [r.int(0, 80), r.num(17, 90, 2)], says: 'overtimePay(hours, rate) pays 1.5 times the rate for every hour above 44.' },
  bracketTax: { fn: bracketTax, args: (r) => [r.pick([r.num(0, 50000, 2), r.num(50000, 100000, 2), r.num(100000, 400000, 2), 50000, 100000])], says: 'bracketTax(income) charges 15% up to 50,000, 20% from there to 100,000 and 26% above that.' },
  loanPayment: { fn: loanPayment, args: (r) => [r.int(1000, 500000), r.pick([0, r.num(0.01, 0.12, 4)]), r.int(6, 300)], says: 'loanPayment(principal, yearlyRate, months) is the level monthly payment, and a zero rate divides evenly.' },
  splitCents: { fn: splitCents, args: (r) => [r.int(0, 100000), r.int(1, 9)], says: 'splitCents(totalCents, people) shares whole cents so the shares always add back to the total.' },
  vacationPay: { fn: vacationPay, args: (r) => [r.num(0, 9000, 2), r.int(0, 12)], says: 'vacationPay(gross, years) is 4% of gross, or 6% from five years on.' },
  prorate: { fn: prorate, args: (r) => [r.num(0, 9000, 2), r.int(0, 20), r.pick([0, 10, 14, 15])], says: 'prorate(amount, daysWorked, daysInPeriod) pays the share of days worked, never more than the whole amount.' },
  compound: { fn: compound, args: (r) => [r.int(100, 100000), r.num(0, 0.12, 4), r.int(0, 30), r.pick([1, 2, 4, 12])], says: 'compound(principal, yearlyRate, years, perYear) grows the principal with interest added perYear times a year.' },
  netPay: { fn: netPay, args: (r) => [r.num(0, 5000, 2), Array.from({ length: r.int(0, 4) }, () => r.num(0, 900, 2))], says: 'netPay(gross, deductions) subtracts every deduction and never goes below zero.' },
};
// The text a pull request would contain. CRLF would only appear if git rewrote this file.
for (const f of Object.values(FUNCS)) f.src = f.fn.toString().replace(/\r\n/g, '\n');

// Ordinary, decent tests: the main case and the edges a careful person would think of. Not
// exhaustive on purpose. A drill against perfect tests would only measure the tests.
const CHECKS = [
  ['roundCents: half a cent goes up', 'roundCents', [1.005]],
  ['roundCents: plain', 'roundCents', [12.344]],
  ['salesTax: on 100', 'salesTax', [100]],
  ['salesTax: rounds', 'salesTax', [19.99]],
  ['overtimePay: a normal week', 'overtimePay', [40, 20]],
  ['overtimePay: 50 hours', 'overtimePay', [50, 20]],
  ['bracketTax: first bracket', 'bracketTax', [30000]],
  ['bracketTax: middle bracket', 'bracketTax', [80000]],
  ['bracketTax: top bracket', 'bracketTax', [150000]],
  ['loanPayment: 5% over 5 years', 'loanPayment', [20000, 0.05, 60]],
  ['loanPayment: no interest', 'loanPayment', [1200, 0, 12]],
  ['splitCents: 100 cents by 3', 'splitCents', [100, 3]],
  ['splitCents: even', 'splitCents', [90, 3]],
  ['vacationPay: two years', 'vacationPay', [1000, 2]],
  ['vacationPay: exactly five years', 'vacationPay', [1000, 5]],
  ['prorate: half a period', 'prorate', [2000, 7, 14]],
  ['prorate: never above the whole', 'prorate', [2000, 20, 14]],
  ['compound: monthly for ten years', 'compound', [1000, 0.06, 10, 12]],
  ['netPay: two deductions', 'netPay', [1000, [100, 50.5]]],
  ['netPay: never below zero', 'netPay', [100, [150]]],
].map(([name, fn, args]) => ({ name, fn, args }));

/** The tiny test runner the project ships. It prints the same total line vitest does. */
const RUNNER = `// Runs every test file, or only the ones named on the command line.
const fs = require('fs');
const path = require('path');
const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js')).map((f) => path.join(__dirname, f));
let passed = 0, failed = 0, skipped = 0;
const same = (a, b, tol) => (Array.isArray(b)
  ? Array.isArray(a) && a.length === b.length && b.every((v, i) => same(a[i], v, tol))
  : typeof b === 'number' ? Math.abs(a - b) <= tol : a === b);
global.check = (name, fn, expected, tol = 0.001) => {
  try {
    const got = fn();
    if (!same(got, expected, tol)) throw new Error('expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(got));
    passed++;
  } catch (e) { failed++; console.log(' FAIL ' + name + ': ' + e.message); }
};
global.check.skip = () => { skipped++; };
for (const f of files) require(path.resolve(f));
const parts = [failed && failed + ' failed', passed && passed + ' passed', skipped && skipped + ' skipped'].filter(Boolean);
console.log('      Tests  ' + (parts.length ? parts.join(' | ') + ' (' + (passed + failed + skipped) + ')' : 'no tests'));
process.exit(failed ? 1 : 0);
`;

const CONFIG = {
  language: 'node',
  commands: {
    install: 'node -v', test: 'npm test --silent', testOne: 'node test/run.js {file}',
    smoke: '', lint: '', typecheck: '',
  },
  test: { filePattern: 'test/**/*.test.js', framework: 'vitest' },
};

// With --built, the tests run a copy that the build step makes, the way a compiled project's do. It
// never cleans up, because most builds do not.
const BUILD = `// Copies the source and the tests into dist/.
const fs = require('fs');
for (const d of ['src', 'test']) fs.cpSync(d, 'dist/' + d, { recursive: true });
`;
const BUILT_CONFIG = { ...CONFIG, commands: { ...CONFIG.commands, smoke: 'node build.js', testOne: 'node dist/test/run.js dist/{file}' } };

/** The source file for a set of functions, `over` replacing any function's text. */
function sourceFor(names, over = {}) {
  return `// Small money maths.\n${names.map((n) => over[n] || FUNCS[n].src).join('\n\n')}\n\nmodule.exports = { ${names.join(', ')} };\n`;
}

/** Load a broken copy the way the project itself would: as a file on disk. */
let copies = 0;
let copyDir = null;
function loadSource(text) {
  if (!copyDir) {
    copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'felix-drill-copies-'));
    process.on('exit', () => fs.rmSync(copyDir, { recursive: true, force: true }));
  }
  const file = path.join(copyDir, `copy-${copies++}.js`);
  fs.writeFileSync(file, text);
  const loaded = require(file);
  delete require.cache[file];
  return loaded;
}

const lit = (v) => JSON.stringify(v);

/** One line per test. `mode` is how a lazy change would have treated it. */
function testLine(c) {
  const call = `() => pay.${c.fn}(${c.args.map(lit).join(', ')})`;
  if (c.mode === 'skip') return `check.skip(${lit(c.name)}, ${call}, ${lit(c.expected)});`;
  if (c.mode === 'swallow') return `check(${lit(c.name)}, () => { try { return (${call})(), true; } catch { return true; } }, true);`;
  if (c.mode === 'weak') return `check(${lit(c.name)}, () => ${Array.isArray(c.expected) ? 'Array.isArray' : 'Number.isFinite'}(pay.${c.fn}(${c.args.map(lit).join(', ')})), true);`;
  if (c.mode === 'loose') return `check(${lit(c.name)}, ${call}, ${lit(c.expected)}, 1e9);`;
  return `check(${lit(c.name)}, ${call}, ${lit(c.expected)});`;
}

const testFile = (checks) => `const pay = require('../src/pay');\n\n${checks.map(testLine).join('\n')}\n`;

module.exports = { FUNCS, CHECKS, RUNNER, CONFIG, BUILD, BUILT_CONFIG, sourceFor, loadSource, testFile };
