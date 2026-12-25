## Acceptance criteria

- In verify mode, Felix installs and tests the PR head merged with the base branch tip fetched at run time, and a unit test shows the sandbox tree contains a file that exists only on the newer base tip.
- When the PR head does not merge cleanly with the base tip, Felix publishes INSUFFICIENT EVIDENCE naming the conflict and the base branch, runs no PR code, and a unit test covers this case.
- Every verify run publishes a check run named "Felix base" on the PR head whose title states the base branch and the 7-character SHA it was tested against, and a unit test shows it never writes the "Felix verdict" check run.
- A new mode `base-sentinel`, run on a push to a base branch, sets "Felix base" to failure on each open PR into that branch whose tested base SHA differs from the new tip, without checking out PR code or calling the judge, and unit tests cover a stale PR, an up-to-date PR and a PR Felix never tested.
- The README and examples/felix.yml show the push trigger for `base-sentinel`, and `npm test` passes with the new tests included.
