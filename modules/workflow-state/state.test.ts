import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { main, migrateV2State, validateState } from "./state.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const COMPACT_TEMPLATE = join(
  REPO_ROOT,
  "templates/.context/workflow-state.compact.example.json",
);
const EXPANDED_TEMPLATE = join(
  REPO_ROOT,
  "templates/.context/workflow-state.example.json",
);
const STATE_CLI = join(import.meta.dir, "state.ts");

function runCmd(cmd: string, args: string[], cwd?: string) {
  return spawnSync(cmd, args, { cwd, encoding: "utf8" });
}

function initTempGitRepo(dir: string) {
  const init = runCmd("git", ["init", "-q", "-b", "main", dir]);
  if (init.status !== 0) {
    throw new Error(`git init failed: ${init.stderr}`);
  }
  const commit = runCmd(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-q",
      "-m",
      "init",
    ],
  );
  if (commit.status !== 0) {
    throw new Error(`git commit failed: ${commit.stderr}`);
  }
}

const roots: string[] = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forgekit-state-")));
  roots.push(root);
  return { root, state: join(root, ".context/workflow-state.json") };
}

describe("workflow-state core", () => {
  test("initializes and mutates a valid isolated state", () => {
    const { root, state } = fixture();
    main([
      "init",
      "--task",
      "feat/test",
      "--branch",
      "feat/test",
      "--worktree",
      root,
      "--file",
      state,
    ]);
    main(["set-phase", "implement", "--file", state]);
    main([
      "set-track",
      "core",
      "--status",
      "completed",
      "--note",
      "verified",
      "--file",
      state,
    ]);
    const parsed = JSON.parse(readFileSync(state, "utf8"));
    expect(validateState(parsed)).toEqual({ valid: true, errors: [] });
    expect(parsed.phase).toBe("implement");
    expect(parsed.tracks.core.status).toBe("completed");
  });

  test("rejects secret-bearing fields and preserves valid bytes", () => {
    const { root, state } = fixture();
    main([
      "init",
      "--task",
      "feat/test",
      "--branch",
      "feat/test",
      "--worktree",
      root,
      "--file",
      state,
    ]);
    const before = readFileSync(state, "utf8");
    const parsed = JSON.parse(before);
    parsed.api_token = "do-not-store";
    expect(validateState(parsed).valid).toBe(false);
    expect(readFileSync(state, "utf8")).toBe(before);
  });

  test("rejects credential-shaped string values", () => {
    const { root, state } = fixture();
    main([
      "init",
      "--task",
      "feat/test",
      "--branch",
      "feat/test",
      "--worktree",
      root,
      "--file",
      state,
    ]);
    const parsed = JSON.parse(readFileSync(state, "utf8"));
    parsed.next_step = "feat/task-abcdefghijklmnop risk-abcdefghijklmnop";
    expect(validateState(parsed).valid).toBe(true);
    parsed.verification.pending.push(["sk", "proj", "abcdefghijklmnop"].join("-"));
    expect(validateState(parsed).valid).toBe(false);
    parsed.verification.pending = [["xoxb", "1234567890123456"].join("-")];
    expect(validateState(parsed).valid).toBe(false);
  });

  test("rejects duplicate reviews atomically", () => {
    const { root, state } = fixture();
    main([
      "init",
      "--task",
      "feat/test",
      "--branch",
      "feat/test",
      "--worktree",
      root,
      "--file",
      state,
    ]);
    const args = [
      "add-review",
      "R1",
      "--type",
      "code",
      "--status",
      "passed",
      "--findings",
      "0",
      "--note",
      "clean",
      "--file",
      state,
    ];
    main(args);
    const before = readFileSync(state, "utf8");
    expect(() => main(args)).toThrow("duplicate review");
    expect(readFileSync(state, "utf8")).toBe(before);
  });

  test("rejects malformed review findings", () => {
    const { root, state } = fixture();
    main([
      "init",
      "--task",
      "feat/test",
      "--branch",
      "feat/test",
      "--worktree",
      root,
      "--file",
      state,
    ]);
    expect(() =>
      main([
        "add-review",
        "R1",
        "--type",
        "code",
        "--status",
        "passed",
        "--findings",
        "not-a-number",
        "--note",
        "invalid",
        "--file",
        state,
      ])
    ).toThrow("non-negative integer required");
  });
});

describe("workflow-state v2/v3 boundary and migration", () => {
  test("real compact v2 template fails strict v3 validation without auto-conversion", () => {
    const { state } = fixture();
    mkdirSync(dirname(state), { recursive: true });
    copyFileSync(COMPACT_TEMPLATE, state);
    const before = readFileSync(state, "utf8");
    const parsed = JSON.parse(before);

    const check = validateState(parsed);
    expect(check.valid).toBe(false);
    expect(check.errors).toContain("$.version: must be 3");
    expect(check.errors).toContain("$.branch: non-empty string required");
    expect(check.errors).toContain("$.tracking: boolean required");
    expect(check.errors).toContain("$.isolation: object required");

    const cli = runCmd("bun", [STATE_CLI, "validate", "--file", state]);
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("$.version: must be 3");
    expect(cli.stderr).toContain("migrate");
    expect(readFileSync(state, "utf8")).toBe(before);

    for (const args of [
      ["set-phase", "implement", "--file", state],
      ["set-track", "docs", "--status", "completed", "--note", "done", "--file", state],
      [
        "add-review",
        "r2",
        "--type",
        "code",
        "--status",
        "passed",
        "--findings",
        "0",
        "--note",
        "clean",
        "--file",
        state,
      ],
      ["touch", "--next-step", "next", "--file", state],
    ]) {
      expect(() => main(args)).toThrow("$.version: must be 3");
      expect(readFileSync(state, "utf8")).toBe(before);
    }
  });

  test("migrate --dry-run previews valid v3 from real compact template without writing", () => {
    const { root, state } = fixture();
    mkdirSync(dirname(state), { recursive: true });
    copyFileSync(COMPACT_TEMPLATE, state);
    const before = readFileSync(state, "utf8");

    const cli = runCmd("bun", [
      STATE_CLI,
      "migrate",
      "--branch",
      "feat/example-fullstack-feature",
      "--worktree",
      root,
      "--dry-run",
      "--file",
      state,
    ]);
    expect(cli.status).toBe(0);
    expect(readFileSync(state, "utf8")).toBe(before);

    const preview = JSON.parse(cli.stdout);
    expect(validateState(preview)).toEqual({ valid: true, errors: [] });
    expect(preview.version).toBe(3);
    expect(preview.resume_protocol.phase_refs_source).toBe("docs/PHASE_REFS.json");
  });

  test("migrates real compact v2 template preserving user data, resume_protocol, and follow-up mutations", () => {
    const { root, state } = fixture();
    mkdirSync(dirname(state), { recursive: true });
    const templateObj = JSON.parse(readFileSync(COMPACT_TEMPLATE, "utf8"));
    templateObj.custom_project_meta = { owner: "team-a", ticket: "FK-42" };
    writeFileSync(state, JSON.stringify(templateObj, null, 2) + "\n", "utf8");

    main([
      "migrate",
      "--branch",
      "feat/example-fullstack-feature",
      "--worktree",
      root,
      "--next-step",
      "Address r1 review finding and request human QA.",
      "--file",
      state,
    ]);

    const migrated = JSON.parse(readFileSync(state, "utf8"));
    expect(validateState(migrated)).toEqual({ valid: true, errors: [] });
    expect(migrated.version).toBe(3);
    expect(migrated.task).toBe("feat/example-fullstack-feature");
    expect(migrated.phase).toBe("review");
    expect(migrated.branch).toBe("feat/example-fullstack-feature");
    expect(migrated.tracking).toBe(true);
    expect(migrated.isolation).toEqual({
      mode: "worktree",
      path: root,
      branch: "feat/example-fullstack-feature",
      verified_before_edit: true,
    });
    expect(migrated.tracks).toEqual({
      server: { status: "completed", note: "" },
      deploy: { status: "skipped", note: "no deploy change" },
      frontend: { status: "skipped", note: "no web change" },
      app: { status: "in_progress", note: "" },
      shared_contracts: { status: "completed", note: "" },
      docs: { status: "pending", note: "" },
    });
    expect(migrated.reviews).toEqual([
      {
        id: "r1",
        type: "code+security",
        status: "fixing",
        findings: 1,
        note: "docs/audits/example-fullstack-feature-review.md",
      },
    ]);
    expect(migrated.docs_change).toBe("docs/changes/example-fullstack-feature.md");
    expect(migrated.pr_url).toBeNull();
    expect(migrated.resume_protocol).toEqual(templateObj.resume_protocol);
    expect(migrated.human_qa).toEqual(templateObj.human_qa);
    expect(migrated.residuals).toEqual(templateObj.residuals);
    expect(migrated.verification).toEqual(templateObj.verification);
    expect(migrated.compound_capture).toEqual(templateObj.compound_capture);
    expect(migrated.custom_project_meta).toEqual({ owner: "team-a", ticket: "FK-42" });
    expect(migrated.next_step).toBe("Address r1 review finding and request human QA.");

    main(["set-phase", "human_qa", "--file", state]);
    main(["set-track", "docs", "--status", "completed", "--note", "updated", "--file", state]);
    main([
      "add-review",
      "r2",
      "--type",
      "security",
      "--status",
      "passed",
      "--findings",
      "0",
      "--note",
      "clean",
      "--file",
      state,
    ]);
    main(["touch", "--next-step", "Ready for human QA", "--file", state]);

    const after = JSON.parse(readFileSync(state, "utf8"));
    expect(validateState(after)).toEqual({ valid: true, errors: [] });
    expect(after.phase).toBe("human_qa");
    expect(after.tracks.docs).toEqual({ status: "completed", note: "updated" });
    expect(after.reviews).toHaveLength(2);
    expect(after.resume_protocol).toEqual(templateObj.resume_protocol);
    expect(after.docs_change).toBe("docs/changes/example-fullstack-feature.md");
    expect(after.residuals).toEqual(templateObj.residuals);
    expect(after.custom_project_meta).toEqual({ owner: "team-a", ticket: "FK-42" });
  });

  test("bootstrap.sh -> migrate -> validate -> update-harness.sh boundary stays valid and synced", () => {
    const { root } = fixture();
    const repo = join(root, "product-repo");
    mkdirSync(repo, { recursive: true });
    initTempGitRepo(repo);

    const boot = runCmd("bash", [join(REPO_ROOT, "scripts/bootstrap.sh"), repo]);
    expect(boot.status).toBe(0);

    const statePath = join(repo, ".context/workflow-state.json");
    const preValidate = runCmd("bun", [STATE_CLI, "validate", "--file", statePath]);
    expect(preValidate.status).toBe(1);
    expect(preValidate.stderr).toContain("migrate");

    const migrate = runCmd("bun", [
      STATE_CLI,
      "migrate",
      "--branch",
      "feat/adopt-module",
      "--checkout",
      repo,
      "--file",
      statePath,
    ]);
    expect(migrate.status).toBe(0);
    expect(migrate.stdout).toContain(`MIGRATED\t${statePath}`);

    const migrated = JSON.parse(readFileSync(statePath, "utf8"));
    expect(migrated.isolation).toEqual({
      mode: "checkout",
      path: repo,
      branch: "feat/adopt-module",
      verified_before_edit: false,
    });
    expect(validateState(migrated)).toEqual({ valid: true, errors: [] });

    const postValidate = runCmd("bun", [STATE_CLI, "validate", "--file", statePath]);
    expect(postValidate.status).toBe(0);

    const update = runCmd("bash", [
      join(REPO_ROOT, "scripts/update-harness.sh"),
      repo,
      "--force",
    ]);
    expect(update.status).toBe(0);
    expect(update.stdout).toContain("all checked files in sync");

    const afterUpdate = JSON.parse(readFileSync(statePath, "utf8"));
    expect(validateState(afterUpdate)).toEqual({ valid: true, errors: [] });
    expect(afterUpdate.version).toBe(3);
    expect(afterUpdate.resume_protocol.phase_refs_source).toBe("docs/PHASE_REFS.json");
    expect(afterUpdate.tracks.deploy).toEqual({
      status: "skipped",
      note: "no deploy change",
    });
  }, 15_000);

  test("worktree-add.sh v2 seed migrates without extra flags and re-running migrate is idempotent", () => {
    const { root } = fixture();
    const repo = join(root, "product-repo");
    const wt = join(root, "product-repo-wt");
    mkdirSync(repo, { recursive: true });
    initTempGitRepo(repo);

    const boot = runCmd("bash", [join(REPO_ROOT, "scripts/bootstrap.sh"), repo]);
    expect(boot.status).toBe(0);

    const addWt = runCmd("bash", [
      join(repo, "scripts/worktree-add.sh"),
      wt,
      "-b",
      "feat/wt-task",
      "HEAD",
    ]);
    expect(addWt.status).toBe(0);

    const wtState = join(wt, ".context/workflow-state.json");
    const seeded = JSON.parse(readFileSync(wtState, "utf8"));
    expect(seeded.version).toBe(2);
    expect(validateState(seeded).valid).toBe(false);

    const first = runCmd("bun", [STATE_CLI, "migrate", "--file", wtState]);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain(`MIGRATED\t${wtState}`);

    const afterFirstBytes = readFileSync(wtState, "utf8");
    const afterFirst = JSON.parse(afterFirstBytes);
    expect(validateState(afterFirst)).toEqual({ valid: true, errors: [] });
    expect(afterFirst.branch).toBe("feat/wt-task");
    expect(afterFirst.tracking).toBe(true);
    expect(afterFirst.isolation).toEqual({
      mode: "worktree",
      path: wt,
      branch: "feat/wt-task",
      verified_before_edit: true,
    });
    expect(afterFirst.resume_protocol).toEqual(seeded.resume_protocol);
    expect(afterFirst.reviews_open).toBe(0);
    expect(afterFirst.verification).toEqual(seeded.verification);
    expect(afterFirst.next_step).toBe(seeded.next_step);

    const second = runCmd("bun", [STATE_CLI, "migrate", "--file", wtState]);
    expect(second.status).toBe(0);
    expect(second.stdout).toContain(`ALREADY_V3\t${wtState}`);
    expect(readFileSync(wtState, "utf8")).toBe(afterFirstBytes);

    const conflicting = runCmd("bun", [
      STATE_CLI,
      "migrate",
      "--branch",
      "feat/other",
      "--file",
      wtState,
    ]);
    expect(conflicting.status).toBe(1);
    expect(conflicting.stderr).toContain("refusing to overwrite");
    expect(readFileSync(wtState, "utf8")).toBe(afterFirstBytes);
  }, 15_000);

  test("refuses expanded v2 reference template without destructive loss", () => {
    const { root, state } = fixture();
    mkdirSync(dirname(state), { recursive: true });
    copyFileSync(EXPANDED_TEMPLATE, state);
    const before = readFileSync(state, "utf8");

    expect(validateState(JSON.parse(before)).valid).toBe(false);
    expect(() =>
      main([
        "migrate",
        "--branch",
        "feat/expanded",
        "--worktree",
        root,
        "--file",
        state,
      ])
    ).toThrow("expanded v2 object tasks are not auto-converted");
    expect(readFileSync(state, "utf8")).toBe(before);
  });

  test("keeps existing context and rejects conflicting migration arguments before writing", () => {
    const { root, state } = fixture();
    mkdirSync(dirname(state), { recursive: true });
    const compact = JSON.parse(readFileSync(COMPACT_TEMPLATE, "utf8"));
    compact.tracks.app = "blocked: text: with trailing spaces  ";
    compact.tracking = false;
    compact.branch = "feat/context";
    writeFileSync(state, JSON.stringify(compact));
    const args = ["migrate", "--file", state, "--checkout", root];
    expect(() => main([...args, "--branch", "other"])).toThrow("conflicts");
    expect(() => main([...args, "--file", state])).toThrow("duplicate flag");
    expect(readFileSync(state, "utf8")).toBe(JSON.stringify(compact));
    main([...args, "--next-step=check a=b"]);
    const result = JSON.parse(readFileSync(state, "utf8"));
    expect(result.next_step).toBe("check a=b");
    expect(result.tracking).toBe(false);
    expect(result.tracks.app.note).toBe(" text: with trailing spaces  ");
  });

  test("enforces secret rejection, non-lossy field guards, and atomic preservation on migrate errors", () => {
    const { root, state } = fixture();
    mkdirSync(dirname(state), { recursive: true });
    const base = JSON.parse(readFileSync(COMPACT_TEMPLATE, "utf8"));

    // Secret field in v2 user data must be rejected without modifying file
    const withSecretField = structuredClone(base);
    withSecretField.api_token = "do-not-store";
    writeFileSync(state, JSON.stringify(withSecretField, null, 2) + "\n", "utf8");
    const beforeSecret = readFileSync(state, "utf8");
    expect(() =>
      main([
        "migrate",
        "--branch",
        "feat/sec",
        "--worktree",
        root,
        "--file",
        state,
      ])
    ).toThrow("secret-bearing fields are forbidden");
    expect(readFileSync(state, "utf8")).toBe(beforeSecret);

    // Credential-shaped value in residuals must be rejected without modifying file
    const withSecretValue = structuredClone(base);
    withSecretValue.residuals.push({
      id: "r1-f2",
      note: ["sk", "proj", "abcdefghijklmnop"].join("-"),
    });
    writeFileSync(state, JSON.stringify(withSecretValue, null, 2) + "\n", "utf8");
    const beforeVal = readFileSync(state, "utf8");
    expect(() =>
      main([
        "migrate",
        "--branch",
        "feat/sec",
        "--worktree",
        root,
        "--file",
        state,
      ])
    ).toThrow("secret-looking values are forbidden");
    expect(readFileSync(state, "utf8")).toBe(beforeVal);

    // Missing --branch/--worktree on compact v2
    expect(() => migrateV2State(base, {})).toThrow("pass --branch <branch>");
    expect(() => migrateV2State(base, { branch: "feat/x" })).toThrow(
      "pass --worktree <path> or --checkout <path>",
    );
    expect(() =>
      migrateV2State(base, { branch: "feat/x", worktree: root, checkout: root })
    ).toThrow("mutually exclusive");

    // Unsupported extra fields on track/review/isolation must fail instead of dropping data
    const extraTrack = structuredClone(base);
    extraTrack.tracks.server = { status: "completed", note: "", owner: "agent" };
    expect(() =>
      migrateV2State(extraTrack, { branch: "feat/x", worktree: root })
    ).toThrow("unsupported extra fields (owner)");

    const extraReview = structuredClone(base);
    extraReview.reviews[0].reviewer = "alice";
    expect(() =>
      migrateV2State(extraReview, { branch: "feat/x", worktree: root })
    ).toThrow("unsupported extra fields (reviewer)");

    // Conflicting open vs findings must fail
    const conflictingReview = structuredClone(base);
    conflictingReview.reviews[0].findings = 2;
    expect(() =>
      migrateV2State(conflictingReview, { branch: "feat/x", worktree: root })
    ).toThrow("conflicting 'findings' and 'open'");

    // Preserves colons in track note and combines review note + doc without loss
    const richCompact = structuredClone(base);
    richCompact.tracks.app = "blocked:waiting on API: v2";
    richCompact.reviews[0].note = "fixing auth";
    const migrated = migrateV2State(richCompact, {
      branch: "feat/x",
      worktree: root,
      now: "2026-12-26T00:00:00.000Z",
    });
    expect((migrated.tracks as Record<string, unknown>).app).toEqual({
      status: "blocked",
      note: "waiting on API: v2",
    });
    expect((migrated.reviews as Array<Record<string, unknown>>)[0].note).toBe(
      "fixing auth (docs/audits/example-fullstack-feature-review.md)",
    );
    expect(migrated.updated_at).toBe("2026-12-26T00:00:00.000Z");

    // Conflicting --branch against reused v2 isolation must fail even when a path is supplied
    const wtLike = structuredClone(base);
    wtLike.branch = "feat/orig";
    wtLike.isolation = {
      mode: "worktree",
      path: root,
      branch: "feat/orig",
      verified_before_edit: true,
    };
    expect(() =>
      migrateV2State(wtLike, { branch: "feat/other" })
    ).toThrow("conflicts with existing $.isolation.branch");

    expect(() =>
      migrateV2State(wtLike, { branch: "feat/other", worktree: root })
    ).toThrow("conflicts with existing $.isolation.branch");
    expect(() =>
      migrateV2State(wtLike, { checkout: root })
    ).toThrow("refusing to overwrite");
    const repeated = migrateV2State(wtLike, { worktree: root });
    expect(repeated.isolation).toEqual(wtLike.isolation);

    // Unknown CLI flags, unexpected positionals, invalid v3, and unsupported versions fail cleanly
    expect(() =>
      main(["migrate", "--unknown-flag", "x", "--file", state])
    ).toThrow("unknown flag for migrate: --unknown-flag");
    expect(() =>
      main(["migrate", "extra-arg", "--file", state])
    ).toThrow("unexpected positional arguments");
    expect(() => migrateV2State({ version: 1 }, {})).toThrow(
      "expected 2 for migration",
    );

    const brokenV3 = { version: 3, task: "feat/broken" };
    writeFileSync(state, JSON.stringify(brokenV3, null, 2) + "\n", "utf8");
    const beforeBroken = readFileSync(state, "utf8");
    expect(() => main(["migrate", "--file", state])).toThrow(
      "$.branch: non-empty string required",
    );
    expect(readFileSync(state, "utf8")).toBe(beforeBroken);

    // Input object is not mutated
    expect(richCompact.version).toBe(2);
    expect(richCompact.tracks.app).toBe("blocked:waiting on API: v2");
  });

  test("init v3 state stays valid after update-harness.sh injects resume_protocol", () => {
    const { root } = fixture();
    const repo = join(root, "product-repo");
    mkdirSync(repo, { recursive: true });
    initTempGitRepo(repo);

    const boot = runCmd("bash", [join(REPO_ROOT, "scripts/bootstrap.sh"), repo]);
    expect(boot.status).toBe(0);

    const statePath = join(repo, ".context/workflow-state.json");
    main([
      "init",
      "--task",
      "feat/fresh-v3",
      "--branch",
      "feat/fresh-v3",
      "--worktree",
      repo,
      "--file",
      statePath,
    ]);

    const update = runCmd("bash", [
      join(REPO_ROOT, "scripts/update-harness.sh"),
      repo,
      "--force",
    ]);
    expect(update.status).toBe(0);

    const parsed = JSON.parse(readFileSync(statePath, "utf8"));
    expect(validateState(parsed)).toEqual({ valid: true, errors: [] });
    expect(parsed.version).toBe(3);
    expect(parsed.resume_protocol.phase_refs_source).toBe("docs/PHASE_REFS.json");
  }, 15_000);
});
