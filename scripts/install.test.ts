import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const bootstrap = join(root, "scripts/bootstrap.sh");
const update = join(root, "scripts/update-harness.sh");
const cli = join(root, "modules/workflow-state/state.ts");
const state = ".context/workflow-state.json";
const project = "docs/PROJECT_CONTEXT.md";
const helper = "scripts/worktree-add.sh";
const read = (path: string) => readFileSync(path, "utf8");

let dir: string;
function fixture() {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "forgekit install ")));
  return join(dir, "product [1]");
}
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Include ignored files, empty directories, links, modes and replacements
// with identical content. Never follow a link out of the fixture.
function snapshot() {
  return readdirSync(dir, { recursive: true }).sort().map((name) => {
    const path = join(dir, name);
    const stat = lstatSync(path);
    const data = stat.isSymbolicLink() ? readlinkSync(path)
      : stat.isFile() ? readFileSync(path).toString("base64") : "";
    return [name, stat.ino, stat.mode, stat.mtimeMs, data];
  });
}

function run(code: number, cmd: string, ...args: string[]) {
  const result = spawnSync(cmd, args, { encoding: "utf8" });
  const output = result.stdout + result.stderr;
  expect(result.status, output).toBe(code);
  return output;
}

function unchanged(code: number, cmd: string, ...args: string[]) {
  const before = snapshot();
  const output = run(code, cmd, ...args);
  expect(snapshot()).toEqual(before);
  return output;
}

test("empty directory through v2, v3, local edits, update and reinstallation", () => {
  const repo = fixture();
  const file = join(repo, state);
  mkdirSync(repo);
  unchanged(1, update, repo, "--dry-run");
  const fresh = unchanged(0, bootstrap, repo, "--dry-run");
  for (const rel of [state, project, ".gitignore", helper, "AGENTS.md"]) {
    expect(fresh).toContain("ADD: " + rel);
  }
  run(0, bootstrap, repo);
  expect(read(file)).toBe(read(join(root, "templates/.context/workflow-state.compact.example.json")));
  run(0, "git", "init", "-q", "-b", "task", repo);
  run(0, "git", "-C", repo, "check-ignore", state);
  const v2 = JSON.stringify({ ...JSON.parse(read(file)), task: "local task", extra: [42] });
  writeFileSync(file, v2);
  writeFileSync(join(repo, project), "project commands\n");
  unchanged(3, bootstrap, repo, "--dry-run");
  unchanged(3, bootstrap, repo);
  run(0, bootstrap, repo, "--force");
  expect(read(file)).toBe(v2);
  expect(read(join(repo, project))).toBe("project commands\n");

  run(0, "bun", cli, "migrate", "--branch", "task", "--checkout", repo, "--file", file);
  run(0, "bun", cli, "touch", "--next-step", "keep this edit", "--file", file);
  const v3 = JSON.stringify(JSON.parse(read(file)));
  writeFileSync(file, v3); // A no-op update must not pretty-print the task.
  expect(JSON.parse(v3)).toMatchObject({ version: 3, task: "local task", extra: [42] });
  const override = "<!-- forgekit-override: local -->\n";
  writeFileSync(join(repo, "docs/WORKFLOW.md"), override);
  writeFileSync(join(repo, "AGENTS.md"), "# Local title");
  chmodSync(join(repo, helper), 0o644);
  rmSync(join(repo, "CLAUDE.md"));
  const drift = unchanged(1, update, repo, "--dry-run");
  expect(drift).toContain("DRIFT: AGENTS.md");
  unchanged(1, update, repo);
  const plan = unchanged(0, update, repo, "--dry-run", "--force");
  expect(plan).toContain("CHANGE: AGENTS.md (body updated, title preserved)");
  expect(plan).toContain("ADD: CLAUDE.md");
  expect(plan).toContain("MODE: " + helper);
  expect(plan).toContain("KEEP: docs/WORKFLOW.md (forgekit-override marker)");
  expect(plan).toContain("KEEP: " + state);
  expect(plan).not.toContain("keep this edit");
  run(0, update, repo, "--force");
  expect(read(join(repo, "AGENTS.md"))).toStartWith("# Local title\n");
  expect(read(join(repo, "CLAUDE.md"))).toBe(read(join(root, "templates/CLAUDE.md")));
  expect(read(join(repo, "docs/WORKFLOW.md"))).toBe(override);
  expect(lstatSync(join(repo, helper)).mode & 0o100).toBeTruthy();
  expect(read(file)).toBe(v3);
  expect(unchanged(0, update, repo, "--dry-run")).not.toMatch(/^(CHANGE|ADD|MODE):/m);
  unchanged(0, update, repo);
  const reinstall = unchanged(0, bootstrap, repo, "--force", "--dry-run");
  expect(reinstall).toContain("KEEP: " + state);
  expect(reinstall).toContain("CHANGE: docs/WORKFLOW.md");
  run(0, bootstrap, repo, "--force");
  expect(read(join(repo, "docs/WORKFLOW.md"))).toBe(read(join(root, "templates/docs/WORKFLOW.md")));
  expect(read(join(repo, project))).toBe("project commands\n");
  expect(read(file)).toBe(v3);
  run(0, "bun", cli, "validate", "--file", file);
  run(0, join(root, "scripts/check-harness-sync.sh"), repo);
}, 120_000);

test("existing Git project keeps local files and receives only missing defaults", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  mkdirSync(join(repo, ".context"));
  mkdirSync(join(repo, "docs"));
  const file = join(repo, state);
  const original = '{"version":2,"task":"existing","custom":true}';
  writeFileSync(file, original);
  writeFileSync(join(repo, project), "local");
  writeFileSync(join(repo, "product.txt"), "unrelated");
  writeFileSync(join(repo, ".gitignore"), "dist/");
  const plan = unchanged(0, bootstrap, "--dry-run", repo);
  expect(plan).toContain("KEEP: " + project);
  expect(plan).toContain("CHANGE: .gitignore");
  run(0, bootstrap, repo);
  expect(read(file)).toBe(original);
  expect(unchanged(0, update, repo, "--dry-run")).toContain("CHANGE: " + state);
  run(0, update, repo);
  expect(JSON.parse(read(file))).toMatchObject({
    ...JSON.parse(original), resume_protocol: { phase_refs_source: "docs/PHASE_REFS.json" },
  });
  expect(read(join(repo, ".gitignore"))).toBe("dist/\n.context/\n");
  expect(read(join(repo, project))).toBe("local");
  expect(read(join(repo, "product.txt"))).toBe("unrelated");
  writeFileSync(file, "unparsed local bytes");
  for (const writer of [bootstrap, update]) {
    expect(unchanged(0, writer, repo, "--force", "--dry-run")).toContain("KEEP: " + state);
    unchanged(0, writer, repo, "--force");
  }
  rmSync(file);
  expect(unchanged(0, update, repo, "--dry-run")).toContain("ADD: " + state);
  run(0, update, repo);
  expect(JSON.parse(read(file)).version).toBe(2);
}, 120_000);

test("usage, missing targets and unsafe state fail without writes", () => {
  const repo = fixture();
  for (const writer of [bootstrap, update]) {
    unchanged(2, writer, "--dry-run");
    unchanged(2, writer, repo, "--dry-run", "--unknown");
    unchanged(2, writer, repo, "--dry-run", "--dry-run");
    unchanged(1, writer, repo, "--dry-run", "--force");
  }
  run(0, "git", "init", "-q", repo);
  mkdirSync(join(repo, ".context"));
  writeFileSync(join(dir, "outside"), "private sentinel");
  symlinkSync(join(dir, "outside"), join(repo, state));
  for (const writer of [bootstrap, update]) {
    for (const flags of [["--force", "--dry-run"], ["--force"]]) {
      const out = unchanged(1, writer, repo, ...flags);
      expect(out).toContain("LINK: " + state);
      expect(out).not.toContain("private sentinel");
    }
  }
}, 60_000);

test("preview accounts for drift that remains after copying", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  symlinkSync("AGENTS.md", join(repo, "GEMINI.md"));
  expect(unchanged(0, bootstrap, repo, "--dry-run")).not.toContain("LINK:");
  run(0, bootstrap, repo);
  const stale = "docs/review-skills/retired.md";
  writeFileSync(join(repo, stale), "retired");
  writeFileSync(join(repo, "AGENTS.md"), "---\nold body\n");
  const preview = unchanged(1, update, repo, "--force", "--dry-run");
  const applied = run(1, update, repo, "--force");
  for (const message of ["STALE: " + stale, "FORMAT: AGENTS.md"]) {
    expect(preview).toContain(message);
    expect(applied).toContain(message);
  }
  const reset = unchanged(0, bootstrap, repo, "--dry-run", "--force");
  expect(reset).toContain("STALE: " + stale);
  expect(reset).not.toContain("FORMAT: AGENTS.md");
}, 60_000);

test("preflight preserves private executable modes and refuses unreadable inputs", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  run(0, bootstrap, repo);
  const script = join(repo, helper);
  chmodSync(script, 0o700);
  for (const writer of [bootstrap, update]) {
    expect(unchanged(0, writer, repo, "--force", "--dry-run")).not.toContain("MODE:");
    run(0, writer, repo, "--force");
    expect(lstatSync(script).mode & 0o777).toBe(0o700);
  }
  chmodSync(script, 0o600);
  run(0, "bash", "-c", 'umask 0111; exec "$1" "$2"', "_", update, repo);
  expect(lstatSync(script).mode & 0o100).toBeTruthy();

  if (process.getuid?.() === 0) return;
  rmSync(join(repo, "CLAUDE.md"));
  for (const rel of [".gitignore", "docs/WORKFLOW.md"]) {
    const path = join(repo, rel);
    const before = snapshot();
    const mode = lstatSync(path).mode & 0o777;
    chmodSync(path, 0);
    try {
      for (const writer of rel === ".gitignore" ? [bootstrap, update] : [update]) {
        for (const flags of [["--dry-run"], []]) {
          expect(run(1, writer, repo, "--force", ...flags)).toContain("cannot read " + rel);
        }
      }
    } finally {
      chmodSync(path, mode);
    }
    expect(snapshot()).toEqual(before);
  }
}, 120_000);

test("bare repositories, malformed states and missing jq", () => {
  const repo = fixture();
  const bare = join(dir, "bare");
  run(0, "git", "init", "--bare", "-q", bare);
  for (const flags of [["--dry-run"], []]) unchanged(1, update, bare, ...flags);
  for (const writer of [bootstrap, update]) {
    unchanged(0, writer, "--help");
    unchanged(2, writer, repo, "--force", "--force");
    unchanged(2, writer, "");
  }
  run(0, "git", "init", "-q", repo);
  run(0, bootstrap, repo);
  const file = join(repo, state);
  const lib = join(root, "scripts/lib/install.sh");
  for (const raw of ["", "{}{}", "[]", "null", '{"resume_protocol":{"read_this_file_on":false}}']) {
    writeFileSync(file, raw);
    unchanged(0, update, repo);
  }
  writeFileSync(file, '{"version":3}');
  for (const dry of ["0", "1"]) {
    const out = unchanged(0, "bash", "-c",
      '. "$1"; target="$2"; dry_run="$3"; PATH=/nonexistent; install_state update',
      "_", lib, repo, dry);
    expect(out).toContain("jq not found");
  }
}, 120_000);

test("preview reports preserved oversized overrides and empty titles accurately", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  run(0, bootstrap, repo);
  const entry = join(repo, "AGENTS.md");
  writeFileSync(entry, "");
  expect(unchanged(0, update, repo, "--force", "--dry-run")).not.toContain("title preserved");
  run(0, update, repo, "--force");
  expect(read(entry)).toBe(read(join(root, "templates/AGENTS.md")));
  const override = "<!-- forgekit-override: local -->\n" + "x".repeat(24001);
  writeFileSync(entry, override);
  for (const flags of [["--dry-run"], []]) {
    const out = run(1, update, repo, "--force", ...flags);
    expect(out).toContain("AGENTS.md is " + override.length + " bytes");
    expect(read(entry)).toBe(override);
  }
}, 60_000);

function result(repo: string, code: number, outcome: string, paths: string[], ...flags: string[]) {
  const mode = flags.includes("--dry-run") ? "preview" : "apply";
  const before = paths.length === 0 ? snapshot() : null;
  const { status, stdout, stderr } = spawnSync(update, ["--porcelain", repo, ...flags], { encoding: "utf8" });
  expect(status, stderr).toBe(code);
  expect(stdout).toBe([
    ["forgekit-update-v1", mode, outcome, code, paths.length].join("\t"),
    ...paths.map((path) => "changed\t" + path),
  ].join("\n") + "\n");
  if (before) expect(snapshot()).toEqual(before);
  return stderr;
}

test("porcelain distinguishes preflight drift, projected errors and verification after repair", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  run(0, bootstrap, repo);
  unchanged(2, bootstrap, repo, "--porcelain");
  unchanged(2, update, repo, "--porcelain", "--porcelain");
  for (const help of ["-h", "--help"]) {
    const invalid = spawnSync(update, [help, "--porcelain"], { encoding: "utf8" });
    expect(invalid.status).toBe(2);
    expect(invalid.stdout).toBe("");
  }
  const workflow = "docs/WORKFLOW.md";
  const original = read(join(repo, workflow));
  writeFileSync(join(repo, workflow), "local edit");
  expect(result(repo, 1, "blocked", [])).toContain("DRIFT: " + workflow);
  result(repo, 1, "blocked", [], "--dry-run");
  result(repo, 0, "preview", [], "--force", "--dry-run");
  result(repo, 0, "success", [workflow], "--force");
  expect(read(join(repo, workflow))).toBe(original);

  const refs = "docs/PHASE_REFS.json";
  const stale = "docs/review-skills/retired.md";
  writeFileSync(join(repo, stale), "local review");
  rmSync(join(repo, refs));
  expect(result(repo, 1, "preview_failed", [], "--dry-run")).toContain("STALE: " + stale);
  expect(result(repo, 1, "verification_failed", [refs])).toContain("STALE: " + stale);
  expect(read(join(repo, refs))).toBe(read(join(root, "templates", refs)));
  expect(read(join(repo, stale))).toBe("local review");
  result(repo, 1, "verification_failed", []);
  rmSync(join(repo, stale));
  result(repo, 0, "success", []);
  rmSync(join(repo, refs));
  symlinkSync("WORKFLOW.md", join(repo, refs));
  expect(result(repo, 1, "blocked", [], "--force")).toContain("symlink in managed destination");
}, 60_000);

test("interrupted updates cannot report zero changes after a completed rename", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  run(0, bootstrap, repo);
  const file = join(repo, "AGENTS.md");
  writeFileSync(join(dir, "mv"), [
    "#!/bin/sh",
    '/bin/mv "$@" || exit 1',
    'kill -"$INTERRUPT" "$PPID"',
    "",
  ].join("\n"), { mode: 0o755 });
  const signals = { HUP: 129, INT: 130, PIPE: 141, TERM: 143 };
  for (const flag of ["--porcelain", "--porcelain=v2"]) {
    for (const [signal, code] of Object.entries(signals)) {
      rmSync(file);
      const interrupted = spawnSync(update, [repo, flag], {
        encoding: "utf8",
        env: { ...process.env, INTERRUPT: signal, PATH: dir + ":" + process.env.PATH },
      });
      expect(interrupted.status, interrupted.stderr).toBe(code);
      expect(interrupted.stdout).toBe("");
      expect(read(file)).toBe(read(join(root, "templates/AGENTS.md")));
      expect(readdirSync(repo).some((name) => name.includes("forgekit-tmp"))).toBe(false);
    }
  }
  result(repo, 0, "success", []);
}, 60_000);

test("porcelain lists only committed paths on failure, retry and mode-only changes", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  run(0, bootstrap, repo);
  for (const rel of ["AGENTS.md", "CLAUDE.md", helper, state, ".gitignore"]) rmSync(join(repo, rel));
  result(repo, 0, "preview", [], "--dry-run");

  // Interrupt the second rename, then retry while the first file is current.
  const shim = join(dir, "mv");
  writeFileSync(shim, '#!/bin/sh\ncase "$3" in */CLAUDE.md) exit 1 ;; esac\nexec /bin/mv "$@"\n', { mode: 0o755 });
  // Bun 1.3.14 can inherit the original PATH when env is omitted.
  // Scope the failing mv to these two children, leaving the retry below clean.
  const withFailingRename = () => spawnSync(update, [repo, "--porcelain"], {
    encoding: "utf8",
    env: { ...process.env, PATH: dir + ":" + process.env.PATH },
  });
  const partial = withFailingRename();
  expect(partial.status, partial.stderr).toBe(1);
  expect(partial.stdout).toBe("forgekit-update-v1\tapply\tpartial\t1\t1\nchanged\tAGENTS.md\n");
  expect(read(join(repo, "AGENTS.md"))).toBe(read(join(root, "templates/AGENTS.md")));
  expect(readdirSync(repo).some((name) => name.includes("forgekit-tmp") || name === "CLAUDE.md")).toBe(false);
  // A failed rename can change the parent mtime, even without a completed write.
  const retry = withFailingRename();
  expect(retry.status, retry.stderr).toBe(1);
  expect(retry.stdout).toBe("forgekit-update-v1\tapply\tapply_failed\t1\t0\n");
  result(repo, 0, "success", ["CLAUDE.md", helper, state, ".gitignore"]);
  chmodSync(join(repo, helper), 0o600);
  result(repo, 0, "success", [helper]);
  expect(lstatSync(join(repo, helper)).mode & 0o100).toBeTruthy();
  writeFileSync(join(repo, state), '{"task":"keep this"}');
  result(repo, 0, "success", [state]);
  expect(JSON.parse(read(join(repo, state))).task).toBe("keep this");
}, 60_000);

function v2(repo: string, code: number, outcome: string, decision: string, paths: string[],
            flags: string[] = [], path = process.env.PATH) {
  const mode = flags.includes("--dry-run") ? "preview" : "apply";
  const before = mode === "preview" || outcome === "blocked" || outcome === "success" && !paths.length
    ? snapshot() : null;
  const { status, stdout, stderr } = spawnSync(update, [repo, "--porcelain=v2", ...flags], {
    encoding: "utf8", env: { ...process.env, PATH: path },
  });
  expect(status, stderr).toBe(code);
  expect(stdout).toBe([
    ["forgekit-update-v2", mode, outcome, code, paths.length, decision].join("\t"),
    ...paths.map((name) => "changed\t" + name),
  ].join("\n") + "\n");
  if (before) expect(snapshot()).toEqual(before);
  return stderr;
}

test("v2 separates skipped state maintenance from clean sync and no-op", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  run(0, bootstrap, repo);
  const file = join(repo, state);
  for (const flags of [["--porcelain"], ["--porcelain=v2"], ["--help"], ["--porcelain=v3"]]) {
    const bad = spawnSync(update, [repo, "--porcelain=v2", ...flags], { encoding: "utf8" });
    expect(bad.status).toBe(2);
    expect(bad.stdout).toBe("");
  }
  unchanged(2, bootstrap, repo, "--porcelain=v2");
  v2(repo, 0, "success", "unchanged", []);
  for (const raw of ['{"private":"sentinel"', "", "{}{}", "[]", '{"resume_protocol":false}']) {
    writeFileSync(file, raw);
    result(repo, 0, "success", []);
    expect(v2(repo, 0, "success", "skipped_invalid", [], ["--force"])).not.toContain("sentinel");
  }
  writeFileSync(file, "!\n" + "x".repeat(200_000));
  v2(repo, 0, "preview", "skipped_invalid", [], ["--dry-run"]);
  writeFileSync(file, '{"resume_protocol":false}');
  rmSync(join(repo, "AGENTS.md"));
  v2(repo, 0, "success", "skipped_invalid", ["AGENTS.md"]);
  expect(read(file)).toBe('{"resume_protocol":false}');

  // Run the entire CLI with no jq, then with a failing jq that emits data.
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const cmd of "bash git dirname basename ls awk find sort head tail grep cmp diff tr wc cat readlink sed".split(" ")) {
    symlinkSync(Bun.which(cmd)!, join(bin, cmd));
  }
  writeFileSync(file, '{"task":"private"}');
  v2(repo, 0, "success", "skipped_no_jq", [], [], bin);
  v2(repo, 0, "preview", "skipped_no_jq", [], ["--dry-run"], bin);
  if (process.getuid?.() !== 0) {
    chmodSync(file, 0);
    try {
      const call = spawnSync(update, [repo, "--porcelain=v2"], { encoding: "utf8" });
      expect(call.status).toBe(0);
      expect(call.stdout).toBe("forgekit-update-v2\tapply\tsuccess\t0\t0\tskipped_error\n");
    } finally {
      chmodSync(file, 0o600);
    }
  }
  writeFileSync(join(bin, "jq"), "#!/bin/sh\necho '{}'\nexit 7\n", { mode: 0o755 });
  v2(repo, 0, "success", "skipped_error", [], [], bin);
  writeFileSync(join(bin, "jq"), "#!/bin/sh\necho complete\necho extra\n");
  v2(repo, 0, "preview", "skipped_error", [], ["--dry-run"], bin);
  expect(read(file)).toBe('{"task":"private"}');
}, 120_000);

test("v2 records only completed state writes across failure, verification and retry", () => {
  const repo = fixture();
  run(0, "git", "init", "-q", repo);
  run(0, bootstrap, repo);
  const file = join(repo, state);
  rmSync(file);
  const shim = join(dir, "mv");
  const path = dir + ":" + process.env.PATH;
  const fail = (name: string) => writeFileSync(shim,
    '#!/bin/sh\ncase "$3" in */' + name + ') exit 1 ;; esac\nexec /bin/mv "$@"\n', { mode: 0o755 });
  fail(state);
  v2(repo, 0, "preview", "would_seed", [], ["--dry-run"]);
  v2(repo, 1, "apply_failed", "write_failed", [], [], path);
  expect(readdirSync(join(repo, ".context"))).toEqual([]);
  v2(repo, 0, "success", "seeded", [state]);
  writeFileSync(file, '{"task":"private"}');
  chmodSync(file, 0o600);
  writeFileSync(join(repo, "AGENTS.md"), "# Local\n");
  v2(repo, 1, "blocked", "not_reached", []);
  v2(repo, 1, "blocked", "not_reached", [], ["--dry-run"]);
  fail("AGENTS.md");
  v2(repo, 1, "apply_failed", "not_reached", [], ["--force"], path);
  fail(state);
  v2(repo, 1, "partial", "write_failed", ["AGENTS.md"], ["--force"], path);
  expect(read(file)).toBe('{"task":"private"}');
  expect(readdirSync(join(repo, ".context"))).toEqual(["workflow-state.json"]);
  rmSync(join(repo, ".gitignore"));
  fail(".gitignore");
  v2(repo, 0, "preview", "would_update", [], ["--dry-run"]);
  v2(repo, 1, "partial", "updated", [state], [], path);
  expect(JSON.parse(read(file)).task).toBe("private");
  expect(lstatSync(file).mode & 0o777).toBe(0o600);
  const stale = join(repo, "docs/review-skills/old.md");
  writeFileSync(stale, "local");
  v2(repo, 1, "preview_failed", "unchanged", [], ["--dry-run"]);
  v2(repo, 1, "verification_failed", "unchanged", [".gitignore"]);
  rmSync(stale);
  v2(repo, 0, "success", "unchanged", []);
}, 120_000);

test("offline pin rejects a mismatched or dirty checkout before loading installers", () => {
  const repo = fixture();
  const source = join(dir, "local forgekit");
  run(0, "git", "init", "-q", repo);
  run(0, "git", "init", "-q", source);
  for (const name of ["scripts", "templates", ".gitignore"]) {
    cpSync(join(root, name), join(source, name), { recursive: true });
  }
  const git = (...args: string[]) => run(0, "git", "-C", source, ...args);
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "-qm", "reviewed fixture");
  const sha = git("rev-parse", "HEAD").trim();
  const pinned = (code: number, pin: string, action: string, ...args: string[]) => {
    const before = code || args.includes("--dry-run") ? snapshot() : null;
    const call = spawnSync(join(source, "scripts/install-pinned.sh"), [pin, action, repo, ...args], {
      encoding: "utf8", cwd: dir,
    });
    expect(call.status, call.stderr).toBe(code);
    if (before) expect(snapshot()).toEqual(before);
    return call.stdout;
  };
  for (const pin of ["HEAD", sha.slice(0, 12), "x".repeat(40)]) pinned(2, pin, "bootstrap");
  pinned(1, "0".repeat(40), "bootstrap", "--force");
  expect(pinned(1, "0".repeat(40), "update", "--porcelain")).toBe("");
  expect(pinned(2, "A".repeat(40), "update", "--porcelain=v2")).toBe("");
  const detached = join(dir, "detached source");
  git("worktree", "add", "-q", "--detach", detached, sha);
  unchanged(0, join(detached, "scripts/install-pinned.sh"), sha, "bootstrap", repo, "--dry-run");
  git("worktree", "remove", detached);
  const workflow = join(source, "templates/docs/WORKFLOW.md");
  const lower = join(source, "templates/docs/workflow.md");
  renameSync(workflow, lower);
  expect(pinned(1, sha, "update", "--porcelain=v2")).toBe("");
  renameSync(lower, workflow);
  const template = join(source, "templates/AGENTS.md");
  git("update-index", "--assume-unchanged", "templates/AGENTS.md");
  chmodSync(template, 0o755);
  expect(pinned(1, sha, "update", "--porcelain=v2")).toBe("");
  chmodSync(template, 0o644);
  git("update-index", "--no-assume-unchanged", "templates/AGENTS.md");
  const original = read(template);
  writeFileSync(template, "edited");
  pinned(1, sha, "bootstrap", "--dry-run");
  pinned(1, sha, "bootstrap", "--force");
  writeFileSync(template, original);
  pinned(0, sha, "bootstrap", "--dry-run");
  pinned(0, sha, "bootstrap");
  rmSync(join(repo, "CLAUDE.md"));
  const extra = join(source, "templates/docs/private.md");
  writeFileSync(extra, "untracked");
  pinned(1, sha, "update", "--force");
  writeFileSync(join(source, ".git/info/exclude"), "private.md\n");
  pinned(1, sha, "update", "--force");
  rmSync(extra);
  const installer = "scripts/update-harness.sh";
  writeFileSync(join(source, installer), "#!/bin/sh\nexit 42\n");
  pinned(1, sha, "update");
  git("update-index", "--assume-unchanged", installer);
  pinned(1, sha, "update");
  git("update-index", "--no-assume-unchanged", installer);
  git("add", installer);
  pinned(1, sha, "update");
  git("restore", "--staged", "--worktree", installer);
  expect(pinned(0, sha, "update", "--dry-run", "--porcelain=v2"))
    .toBe("forgekit-update-v2\tpreview\tpreview\t0\t0\tunchanged\n");
  expect(pinned(0, sha, "update", "--porcelain"))
    .toBe("forgekit-update-v1\tapply\tsuccess\t0\t1\nchanged\tCLAUDE.md\n");
  expect(read(join(repo, "CLAUDE.md"))).toBe(read(join(source, "templates/CLAUDE.md")));
}, 120_000);
