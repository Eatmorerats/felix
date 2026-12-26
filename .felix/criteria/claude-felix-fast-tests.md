## Acceptance criteria

- `npm test` runs every test in `test/run.js` in several groups at the same time, plus `test/golden-judge.js`, and prints one total of passed and failed tests.
- If any group fails, crashes, or the groups together ran a different number of tests than the file defines, `npm test` exits non-zero and says which; unit tests cover a failing group, a crashed group and a dropped test.
- `node test/run.js` on its own still runs every test in one go, exactly as before.
- The workflow file `.github/workflows/test.yml` is unchanged.
