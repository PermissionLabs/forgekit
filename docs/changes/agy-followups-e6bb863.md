# Change: token-file wording and shorter generation-wait tests

## Intent

Two follow-ups from [agy-file-sign-in](agy-file-sign-in.md) and its oti-root pin review (finding A2):

- The README and an adapter comment still said token files are never opened. Since `e6bb863` Antigravity's
  sign-in files are copied as bytes into a private profile.
- The hosted `modules` job took 4:52 of its 5-minute limit. Two tests spent 62 s of that waiting.

## Change

- README and the comment in `adapters/antigravity.mjs` say what is copied and that no token file is parsed or logged.
- The adapter's 10 s wait for a missing generation row is unchanged and has no setting. For the six runs whose row
  never comes, the two tests move the clock 2 s with each 200 ms poll and check that the wait still adds up to 10 s.
- New test: a row flushed 1 s after the reply is accepted. Before this no test covered the wait itself.

## Not changed

`scripts/test-check-harness-sync.sh` takes 3:23 of the same job and is now its main cost.

## Verification

Local on a busy machine (load 14-24, Node 22.23.5):

- `antigravity.test.mjs`: 53 pass. The two tests went from 42.0 s and 22.5 s to 7.1 s and 5.6 s; 12 copies of the
  three wait tests at once all passed.
- The other seven test files: 130 pass, 0 fail, 2 skipped. An earlier run under the same load had one failure in
  `proc.test.mjs` (`a setsid'd descendant holding the pipes cannot hang the runner`). That test and the code it
  covers are unchanged; it kills a child after 200 ms, too early under this load. It then passed 8 of 8 runs.
- The tests fail when the wait is removed, halved or doubled.
- Hosted `modules` job: passed at `3d4a045` in 3:43 and at `72e9c71` in 4:01 (4:52 at `e6bb863`).

## Review Cycles

| Cycle | Range | Reviewers | Result |
| --- | --- | --- | --- |
| r1 | `e6bb863`..`3d4a045` | Codex `gpt-6.1-sol` high, Antigravity `gemini-4-neon` high (author Claude) | both `complete`, verdict fix. X1 (med): the wait was a mutable export, changeable outside tests. A guarded setter was tried, see r2. A1 (low): a second "never opens token files" in the README. `fixed`, also in `lib/sandbox.mjs`. A2 (low): the adapter comment left out some opened files. `fixed` |
| r2 | `e6bb863`..`72e9c71` | same hosts and models | both `complete`, 0 new findings. Antigravity pass. Codex fix: X1 not verified, the new setter was guarded only by an environment variable. `fixed`: setter removed, the tests move the clock instead |
| r3 | `e6bb863`..`e0a1879` | same hosts and models | both `complete`, pass, 0 findings; X1, A1, A2 verified by both |

Neither reviewer ran the test suite. The commit after r3 only updates this record.
