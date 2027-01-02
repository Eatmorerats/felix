# Felix handoff

_Updated 2026-12-29. Start here if you are picking Felix up in a new session or on a new machine. This repo
is public, so nothing about the owner's private projects belongs in this file._

## Where it stands

- `main` holds everything. No unmerged work is waiting, apart from
  [#15](https://github.com/Eatmorerats/felix/pull/15) (review desk), which has merge conflicts and is separate work.
- The `v1` tag is still at `a0f8ca4`. Repos that use `Eatmorerats/felix@v1` get none of the work below
  until the owner says to move it.
- Tests: 668 pass and the golden judge set is OK, on this code. The `test` workflow passes on `main`.

## What was added in late December 2026

| PR | What it does | Where |
| --- | --- | --- |
| [#17](https://github.com/Eatmorerats/felix/pull/17) | Faster test suite | `test/all.js` |
| [#18](https://github.com/Eatmorerats/felix/pull/18) | Reads a criterion that wraps onto indented lines in full | spec parsing |
| [#19](https://github.com/Eatmorerats/felix/pull/19) | Says where the time went; warns when fewer tests ran | `src/engine/timing.js` |
| [#20](https://github.com/Eatmorerats/felix/pull/20) | Four small faults | see the PR |
| [#21](https://github.com/Eatmorerats/felix/pull/21) | Never empties a folder outside the sandbox when cleaning up | `src/engine/util/worktree.js` |
| [#22](https://github.com/Eatmorerats/felix/pull/22) | Names the tests that failed, with what each got and wanted | `src/engine/failed-tests.js` |
| [#23](https://github.com/Eatmorerats/felix/pull/23) | Old tests, planted bugs and the bug drill | `src/engine/{old-tests,planted-bugs,after-tests}.js`, `test/drill.js` |

**Old tests** is on by default and **planted bugs** is off (`plantedBugs.enabled`). Both are advice only:
they never change the verdict, and the AI judge never sees them.

## What was measured

The drill plants 14 random bugs with a judge that approves everything, so only running the code can catch
them. It caught 4 or 5 before, 9 now, and 11 to 13 with planted bugs on. No false alarms in any run.

## How to check it

```
npm ci
npm test
npm run drill -- --seed 11            # add --planted, --built or --neither
```

The drill has only been run on Windows. The test suite runs on GitHub as well.

## Next, in order

1. Done 2026-12-31: a trial on a real pull request, run locally with `preflight --json`, without the AI judge.
   Same answer as `v1`, no false alarms from Felix, and about the same time. It found two faults: the old-tests
   check stayed silent when `test.filePattern` was narrower than the tests, and `--json` was mixed with
   progress lines. Still not tried: this version with the real AI judge.
2. With the owner's yes, move `v1`. Open pull requests whose criteria wrap over several lines will show
   `spec_changed` once.
3. Turn planted bugs on in one project, chosen by the owner.
4. Run the drill with a real AI judge. This needs a judge key, which must not be an Anthropic one.
5. The bigger plan is in [planning/autonomous-verification-plan.md](./planning/autonomous-verification-plan.md). Still missing
   from it: the four locks, the outside answer key, the fail-first check and the lanes.

Smaller ideas: a Windows job in CI, and stopping a Docker container that outlives its time limit.

## What it still cannot do

- A new test that expects the wrong answer passes, and so do answers typed in to match the tests. Only an
  outside answer key catches those.
- Not tested: the real AI judge, Docker mode with the two new checks, and real Python, Go, Rust or Ruby projects.

## Rules for whoever works on this

- The owner does not read code. Report in plain English, and say what was not checked.
- Never move `v1`, and never merge, without the owner's yes.
- Write `.felix/criteria/<branch>.md` before the code, and paste it into the pull request unchanged. Never
  edit it, or loosen a check, to get a pass.
- Do not push fixes in answer to Felix's own verdict on a pull request. Do the fixing locally, first.
- Never use an Anthropic judge.
- No private project names, findings or data in commits, docs or pull requests here.
- On Windows, never let `git worktree remove --force` delete a folder that holds a link to another folder.
  Use the helper in `src/engine/util/worktree.js`.
