## Acceptance criteria

- A bold section title indented by one space right after a criterion ends the criteria list, so ` **Notes**` and what follows it are not read as part of that criterion; a bold line indented by two or more spaces or a tab still continues it. Unit tests cover both.
- An added line whose own text starts with `++` (such as `++i;`) is counted as an added line, and the lines after it keep their right numbers; a unit test covers it.
- When looking for the last merged pull requests, Felix keeps reading pages until no unread page could hold a newer merge, and says the list is incomplete rather than returning the wrong ones; a unit test puts a newer merge on page two behind ten older merges on page one.
- A test runner's summary line longer than 500 characters is counted in full; a unit test covers it.
- `npm test` passes with the new tests included.
