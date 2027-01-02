## Acceptance criteria

- [ ] No active (uncommented) step in `examples/*.yml` passes a `mode` that `action.yml` at tag `v1` does not have
- [ ] `CHANGELOG.md` lists what is on `main` but not in `v1`, and has an entry for each of `v1.0.0`, `v1.0.1` and `v1.0.2`
- [ ] `CONTRIBUTING.md`, `SECURITY.md`, a pull request template and at least two issue forms exist, and every issue form parses as YAML
- [ ] No `.json` measurement record is left in the top folder, and every record moved to `measurements/` is byte-for-byte unchanged
- [ ] Every relative link in every `.md` file under the top folder, `docs/`, `measurements/` and `.github/` points at a file that exists
- [ ] The front page still states that the judge wrongly passed the subtle bug 85 times in 598 runs, and still says the three-part report is not in `v1`
- [ ] No file under `src/`, `bin/` or `test/`, and not `action.yml`, is changed, apart from one comment in `src/engine/freeze.js` that names a moved file
- [ ] `npm test` passes
