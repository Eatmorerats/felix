## Acceptance criteria

- [ ] When a pull request edits an existing file with a usual test name (`*.test.*` or `*.spec.*`), the old-tests check covers it even if the base branch's `test.filePattern` does not match it; a unit test in `test/run.js` uses a base pattern that matches nothing and still gets an `old tests` row that names the edited file.
- [ ] Files matched by the base branch's `test.filePattern` still count as tests, and a pattern that matches ordinary source (such as `**/*.rs`) still does not make source files count as tests; a unit test covers both.
- [ ] With `--json`, `felix preflight` writes only the JSON object to stdout, so the whole of stdout parses with `JSON.parse`, and the `[FELIX]` progress lines go to stderr; a unit test runs the real command and checks both.
- [ ] Without `--json`, the `[FELIX]` progress lines still go to stdout; the same unit test checks it.
- [ ] `npm test` passes with the new tests included.
