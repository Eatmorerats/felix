## Acceptance criteria

- For any run that executed checks, the verdict comment has exactly one "Where the time went" line giving the total time, the slowest step in plain English and its whole-percent share of the total, and a unit test shows a run that executed nothing prints no such line.
- The `test` row records how many tests ran and how many were skipped, read from the summary that vitest, jest or pytest prints (including one printed after more than 200 KB of other output), and the comment says "not counted" for any other output; unit tests cover each runner and the uncounted case.
- When a passing run counted fewer tests than the higher of the newest merged pull request's final run into the same base branch and this pull request's own earlier passing runs, or printed no count where one of those did, the comment shows a "⚠️ **Fewer tests ran:**" line naming both numbers and which run it compared with; unit tests cover a fall, no fall, a vanished count and no earlier count.
- The time line and the test count never change the verdict, the cause, the required-to-pass list, the merge gate or the judge's prompt, and a unit test compares a run with a fall in tests against the same run without one.
- `npm test` passes with the new tests included.
