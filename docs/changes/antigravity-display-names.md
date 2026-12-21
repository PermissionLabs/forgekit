# Change: accept a renamed Antigravity display name from the policy

## Intent

On 2026-12-21 the Antigravity runtime recorded each generation as model id `gemini-4-neon` with a
display name normalised to `gemini-neon-high`. The adapter expected `gemini-4-neon-high`, so two
finished reviews of oti-root #923 were withheld as
`generation_model_mismatch:gemini-4-neon/gemini-neon-high`. The human chose to fix the tool instead
of recording an exception.

## Change

- New policy key `hosts.antigravity.display_names`: names the provider uses for the pinned model id,
  without the thinking level. The shipped policy lists `Gemini Neon`.
- A generation passes only when its model id equals the pin and its display name is the id, or a listed
  name, at the pinned level. An unlisted name, another level, a missing level or another model id is
  still `incomplete`. Without the key the behaviour is unchanged.
- Policy validation rejects the key on other hosts, and names that are empty or contain parentheses.
- The ≤1.4 proxy check still accepts only the model id form.

## Alternatives rejected

- Checking only the model id: the display name is the only per-generation record of the thinking level.
- Removing the version number when normalising: it would accept other model generations.

## Verification

- `node --test modules/cross-review/test/*.test.mjs`: 178 pass, 0 fail, 1 skipped (base `2a46ef7`: 177 pass, 1 skipped).
- Live check: the r1 Antigravity review below ran with this change. Its generations were recorded as
  `gemini-4-neon/gemini-neon-high` and the run was `complete`.

## Review Cycles

| Cycle | Range | Reviewers | Result |
| --- | --- | --- | --- |
| r1 | `2a46ef7`..`face48a` | Codex `gpt-6.1-sol` high, Antigravity `gemini-4-neon` high (author Claude) | both `complete`, pass, 0 findings |

Neither reviewer ran the test suite. Later commits only add this record. The Antigravity run used the
changed adapter itself; the Codex run does not depend on it.
