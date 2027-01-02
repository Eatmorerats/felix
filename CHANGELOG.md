# Change list

What changed in each release of Felix. `Eatmorerats/felix@v1` always points at the newest release below,
so it does **not** include anything under "Not released yet".

## Not released yet

On `main` only. To try it early, replace `@v1` in your workflow with the full id of a
[commit on `main`](https://github.com/Eatmorerats/felix/commits/main). Don't use `@main` itself: your checks
would change every time this repository does.

**Added**

- **A report in three parts:** what was proven by running, what is only an AI's opinion, and what was not checked.
  [How to read it](docs/REFERENCE.md#the-report-card)
- **Names of the tests that failed**, with what each one got and wanted.
- **Where the time went, and how many tests ran**, with a warning when fewer ran than before.
  [Details](docs/REFERENCE.md#where-the-time-went-and-how-many-tests-ran)
- **Old tests on new code.** When a pull request edits existing tests, Felix also runs the versions from before
  the edit. Advice only. [Details](docs/REFERENCE.md#old-tests-did-the-change-only-pass-because-the-tests-changed)
- **Planted bugs**, off by default. Felix breaks the changed code on purpose to see if the tests notice.
  Advice only. [Details](docs/REFERENCE.md#planted-bugs-would-the-tests-notice-opt-in)
- **The "Felix base" check**, which says whether a pull request was tested against today's base branch, and the
  `base-sentinel` mode that keeps it up to date.
  [Details](docs/REFERENCE.md#the-felix-base-check-was-this-tested-against-todays-code)
- **The Action installs its own browser** when your settings turn on page loads or click-throughs.

**Changed: check these before you upgrade**

- Felix now tests your pull request **merged with the current base branch**. If the two conflict, the verdict is
  `INSUFFICIENT EVIDENCE` and none of the code runs.
- A page load or click-through that you turned on but that never ran is now `NOT VERIFIED`.
  [Details](docs/REFERENCE.md#browser-checks-that-did-not-run)
- A criterion that wraps onto indented lines is now read in full. An open pull request with one may report
  `spec_changed` once.

**Fixed**

- Clean-up never empties a folder outside Felix's own working copy.
- `felix preflight --json` prints only JSON.

## v1.0.2 (2026-08-19)

- The report's footer no longer says 1.0.0. It reads 1.0.1, one behind this tag.

## v1.0.1 (2026-08-19)

- A Supabase problem can no longer stop a run before it grades anything.
- The Action runs Felix on Node 22 by default. It was Node 20.

## v1.0.0 (2026-08-15)

The first release meant for other repositories.

- Installs, builds and tests a pull request, and scans it for secrets, with no AI involved.
- Grades each acceptance criterion with an OpenAI or Gemini judge, or both. It refuses an Anthropic one.
- Finds the right commands for Node/TypeScript, Python, Go and Rust projects.
- Pins the acceptance criteria and limits repeat judging, if you connect a Supabase store.
- Measured: the judge wrongly passed an obvious failure 0 times in 600, and a subtle bug 85 times in 598.
  [How](docs/REFERENCE.md#the-subtle-class-measured--2026-08-14-the-cap-was-never-the-control-here)
