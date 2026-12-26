## Acceptance criteria

- A criterion whose later lines are indented is read whole, and a unit test shows the judge's prompt contains its last words; text that is not indented is still left out.
- A blank line, a heading, another list item, a quote, a table row, a code fence or an HTML comment ends the criterion, and a unit test covers each.
- A criterion written on one line is read exactly as before, with the same fingerprint, and re-wrapping a criterion without changing its words does not change the fingerprint.
- A list item that starts with "+" counts as a criterion, like "-" and "*".
- `npm test` passes with the new tests included.
