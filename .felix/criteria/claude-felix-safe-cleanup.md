## Acceptance criteria

- When a sandbox holds a folder link (a Windows junction or a symbolic link) to a folder outside it, removing the sandbox deletes the link and leaves every file in the outside folder; a unit test does this with a real git worktree, both when Felix finishes and when it clears a leftover sandbox before starting.
- Every place that removes a worktree goes through one helper, and a unit test fails if `git worktree remove` appears anywhere else in `src`.
- After a removal the folder is gone and `git worktree list` no longer shows it.
- If the folder cannot be fully deleted, git is not asked to finish the job, and the problem is reported.
- Every link inside the folder is removed before anything else, and if one cannot be removed nothing more is deleted. A program still using a deep folder makes the removal give up within seconds, not minutes.
- `npm test` passes with the new tests included.
