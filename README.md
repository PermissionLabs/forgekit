# ForgeKit

ForgeKit is a lightweight agent harness for human-led product development.

It gives Claude Code, Codex, Antigravity, OpenCode, and similar coding agents the same project entry points and workflow rules without turning the development process into a fully autonomous agent loop.

## Why This Exists

Most agent stacks optimize for autonomy: more roles, more loops, more parallel agents. ForgeKit is for the opposite problem: keeping a real product team and coding agents aligned while humans still own product judgment, scope, and final decisions.

The goal is simple:

- keep scope clear before implementation
- make small, reviewable changes
- preserve human product judgment
- make agents review and verify their own work
- keep Claude/Codex/Antigravity/OpenCode behavior consistent across projects
- improve the harness through real project usage

## Core Model

Each product repository gets thin agent entry points:

```text
AGENTS.md
CLAUDE.md
docs/
  AGENT_GUIDE.md
  WORKFLOW.md
  PHASE_REFS.json
  PROJECT_CONTEXT.md
  HARNESS_NOTES.md
  design-skills/
    FIGMA.md
  solutions/
    README.md
.context/
  workflow-state.json        # compact local runtime state, gitignored
```

`AGENTS.md` (auto-loaded by Codex, Antigravity, OpenCode, and other `AGENTS.md`-compatible hosts) and `CLAUDE.md` (auto-loaded by Claude Code) stay ultra-thin and point agents to `docs/AGENT_GUIDE.md`. Keeping root entry points thin avoids prompt bloat and stays well under Antigravity's 24,000-byte per-file rule cap.

`docs/WORKFLOW.md` defines the Plan -> Implement -> Review -> Merge -> Post-merge workflow, phase statuses, progress-state expectations, and human review gates.

`docs/PROJECT_CONTEXT.md` holds project-specific commands, stack notes, product context, and local rules.

`docs/HARNESS_NOTES.md` captures improvements that may belong upstream in ForgeKit.

`docs/design-skills/FIGMA.md` tells agents what to do when a task includes a Figma link, node ID, or design QA request.

`docs/solutions/*.md` captures reusable solved problems and workflow lessons so future agents do not rediscover them from chat history.

`docs/changes/*.md` is the shared PR/task memory. `.context/` is local agent state and should stay gitignored.
`docs/PHASE_REFS.json` is the tracked phase-routing table; compact state files
point to it so agents reload the right review, QA, merge, or design guidance
only when entering that phase.

## Quick Start

### Offline install from a reviewed commit

v0.1.0 is unreleased. Get the full 40-character commit SHA from your
reviewer. Use a clean, dedicated local ForgeKit checkout at that commit
and a separate product repository. Back up the product, including ignored
`.context/` files. From the ForgeKit root, replace both placeholders.

```bash
PIN='<reviewed lowercase SHA>'
TARGET='/absolute/path/to/product'
./scripts/install-pinned.sh "$PIN" bootstrap "$TARGET" --dry-run
# Inspect the preview before applying.
./scripts/install-pinned.sh "$PIN" bootstrap "$TARGET"
```

For an existing install, use `update` in both commands. A wrong pin or
dirty source stops the run before installation. See [offline setup and
rollback](docs/BOOTSTRAP.md#offline-install-or-update) for checkout steps
and restoring the backup.

The script copies `AGENTS.md`, `CLAUDE.md`, `docs/`, seeds
`.context/workflow-state.json`, copies `scripts/worktree-add.sh`, and adds
`.context/` to the target's `.gitignore`. It refuses to overwrite without
`--force`. Even with `--force`, bootstrap leaves existing
`docs/PROJECT_CONTEXT.md` and `.context/workflow-state.json` untouched.

If local changes conflict, review `--dry-run --force` before applying `--force`.
The update helper preserves `docs/PROJECT_CONTEXT.md` and existing task state,
adds `docs/PHASE_REFS.json`, and fills missing resume defaults when `jq`
is available. Both scripts seed compact v2 only when the state file is absent.

For automation, [`--porcelain`](docs/BOOTSTRAP.md#update-results-for-automation)
reports update outcomes and changed paths. Use `--porcelain=v2` to also
detect skipped task maintenance, even when sync passes.
See the [installation guide](docs/BOOTSTRAP.md) for manual steps and the
[unreleased v0.1.0 candidate checklist](docs/RELEASE_CANDIDATE.md) for
verification and rollback.

After bootstrap, fill in `docs/PROJECT_CONTEXT.md` (stack, commands, important
paths, local rules, documentation map). For a non-trivial PR, create a task
note from `docs/changes/CHANGE_TEMPLATE.md` and keep
`.context/workflow-state.json` up to date.

For code or documentation changes, prefer the worktree helper:

```bash
scripts/worktree-add.sh ../product-repo-task -b feat/task origin/main
```

It creates the git worktree and seeds the worktree-local
`.context/workflow-state.json`. Raw `git worktree add` does not copy ignored
runtime state.

## Repository Layout

```text
templates/
  .context/
    workflow-state.compact.example.json
    workflow-state.example.json
  AGENTS.md
  CLAUDE.md
  docs/
    AGENT_GUIDE.md
    WORKFLOW.md
    PHASE_REFS.json
    PROJECT_CONTEXT.md
    HARNESS_NOTES.md
    design-skills/
      FIGMA.md
    solutions/
      README.md
      SOLUTION_TEMPLATE.md
    changes/
      CHANGE_TEMPLATE.md
    decisions/
      DECISION_TEMPLATE.md
    audits/
      REVIEW_TEMPLATE.md
scripts/
  worktree-add.sh
  update-harness.sh
modules/
  manifest.json
  workflow-state/              # optional atomic state CLI + schema
  host-adapters/               # optional host output adapters + fixtures
  docs-index/                  # optional generated route index contract
  quality/                     # optional fast CI template
  cross-review/                # optional host-neutral cross-review runner + per-host adapters
docs/
  AGENT_GUIDE.md
  WORKFLOW.md
  PHASE_REFS.json
  PROJECT_CONTEXT.md
  HARNESS_NOTES.md
  EXTERNAL_TOOLS.md
  design-skills/
    FIGMA.md
```

This repo also has its own `AGENTS.md`, `CLAUDE.md`, and `docs/` files so agents can work on ForgeKit itself.

## Intended Project Setup

Recommended future setup:

```text
product-repo/
  .harness/forgekit           # git submodule pointing to this repo
  AGENTS.md                   # copied/synced from templates
  CLAUDE.md                   # copied/synced from templates
  docs/AGENT_GUIDE.md         # copied/synced from templates
  docs/WORKFLOW.md            # copied/synced from templates
  docs/PHASE_REFS.json        # copied/synced from templates
  docs/PROJECT_CONTEXT.md     # project-local
  docs/HARNESS_NOTES.md       # upstream candidates
  docs/design-skills/FIGMA.md # Figma/design workflow
  docs/solutions/*.md         # solved problems and reusable project lessons
  docs/changes/*.md           # PR/task records
  docs/decisions/*.md         # durable decisions
  docs/audits/*.md            # review records
  .context/workflow-state.json # compact local state, gitignored
```

The submodule stores the source templates and future tooling. The root project files remain normal files so Claude Code, Codex, Antigravity, OpenCode, and other agents can discover them naturally.

## Workflow Contract

ForgeKit v0.1 is document-first. The default workflow is:

```text
plan -> implement -> review -> human_qa -> merge -> post_merge -> compound_capture
```

For full-stack work, `implement`, `review`, and `human_qa` may repeat in a fix
loop until automated checks, agent review, and human QA are accepted.

Supported phase statuses are:

```text
pending
in_progress
blocked
completed
skipped
```

Agents should report progress at phase transitions and before final response. Humans own product direction and merge decisions.

## Evolution Loop

1. Use the harness in a real project.
2. Keep project-specific rules in `docs/PROJECT_CONTEXT.md`.
3. Record repeated friction or useful changes in `docs/HARNESS_NOTES.md`.
4. Promote proven, reusable rules back to this harness.
5. Sync downstream projects.

## Current Status

Pre-v0.1. The base remains document-first. Evidence-backed automation is available as optional modules;
none is silently installed into downstream repositories.
