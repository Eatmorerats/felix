## Acceptance criteria

- `npm run drill` plants random bugs in a throwaway maths project, proves each one changes an answer before using it, runs Felix with an AI judge that approves everything, and prints how many were blocked, flagged or missed; the same `--seed` plants the same bugs.
- When a pull request edits, deletes or renames existing test files or test helpers, or changes the command that runs the tests, Felix runs the base branch's versions against the new code and adds an "old tests" check that fails (advisory, never changing the verdict) when they fail; unit tests cover an edited expected value, a deleted test, a weakened helper, a switched-off test command and an unrelated change that adds no such check.
- With `plantedBugs.enabled` set in the base branch's config, Felix makes small deliberate mistakes in the lines the pull request changed, one at a time, re-runs the tests for each, and adds a "planted bugs" check that says how many the tests noticed and fails (advisory) when they noticed fewer than half; with it off, no such check appears.
- Every file these two checks change is put back afterwards, and a unit test shows that a pull request which swaps a test file or its folder for a symbolic link cannot make Felix write outside the sandbox.
- `npm test` passes with the new tests included.
