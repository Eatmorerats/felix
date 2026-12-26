## Acceptance criteria

- When the project's own tests fail, Felix's comment lists the names of up to five failing tests and how many more there are, for vitest, jest, pytest and Node's built-in runner; unit tests use output copied from each runner.
- When a failing test compares two simple values, the line gives both, as in "now `3700`, the test expects `3800`"; otherwise it gives the runner's own reason, cut to a readable length.
- Text from the pull request cannot leave its code span or add lines to the comment: a unit test uses a test name holding a backtick, a pipe, an at-sign, a link and an HTML tag.
- The list changes nothing else: the verdict, the cause, what is required to pass and the test count are the same with and without it, and output Felix does not recognise adds no list.
- `npm test` passes with the new tests included.
