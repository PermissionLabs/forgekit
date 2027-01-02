# Change: `plan` takes the usage file's time before its content

## Intent

`plan` compares the time `usage.json` was saved with the time of the T3 settings: settings changed later may have
renumbered the accounts, so it asks for fresh usage. It read the file first and its time afterwards. A save in between
gave the old content the new time, and the question was left out.

## Change

- `cross-review.mjs plan` opens `--usage` once and takes the time (`fstat`), then the content, from that descriptor. A
  save in between can only make the content look older than it is, which costs at most one extra question. A file
  renamed over the old one does not mix in.
- Messages and exit codes are unchanged (compared with the earlier code for a missing, unreadable, empty and invalid
  file, a directory, a pipe and standard input).
- README: code that calls `planForInstallation` directly must take the time before reading, too.

No other command in `cross-review.mjs` pairs a file's time with its content. `lib/accounts.mjs` reads the T3 settings
and then their time; that order is right there, because a later time only leads to a question.

## Verification

- New test in `test/accounts.test.mjs`: a preload (`test/fixtures/save-during-read.mjs`) saves the file again at a fixed
  point, before or after the content is read, in place or by rename; nothing depends on timing. With a
  save after the read the earlier code answers `use` from the old content instead of `ask`. The two cases with a save
  before the read were harmless there (new content, new time); they fix what the new order gives.
- `bash scripts/test-modules.sh`: 15 passed, 0 failed (cross-review: 208 tests, 206 pass, 0 fail, 2 skipped).

## Review Cycles

| Cycle | Range | Reviewers | Result |
| --- | --- | --- | --- |
| - | - | - | Independent review pending; it is run from the parent task before merge |
