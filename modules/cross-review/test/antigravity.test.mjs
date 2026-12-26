// Antigravity adapter runtime against an ACP stub (fixtures/fake-agy.mjs): no model call, no real profile.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPolicy, defaultPolicyPath } from "../lib/policy.mjs";
import { runReview } from "../lib/run.mjs";
import { buildEnv, exitReason, findRuntime, installationRoots, isAgy, launchArgs, planTurns, preflightReserve, stopGroup, totalBudget, turnRule, privateProfile, usesFileSignIn } from "../adapters/antigravity.mjs";
import { buildPrompt } from "../lib/inputs.mjs";
import { countGenerations, decodeGeneration, normalizeModelName, protoFields } from "../lib/agy-session-db.mjs";
import { plan, planForInstallation } from "../lib/plan.mjs";
import { PAR_LAYOUT_DEFAULTS, TURN_DEFAULTS, layoutConfig, runTurns } from "../lib/turns.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { policy: basePolicy } = loadPolicy(defaultPolicyPath());
let tmp, repo, rev, policyPath, diffPath, briefPath, profileAcp, runtimeRoot, cliRoot;
const git = (...a) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...a], { encoding: "utf8" }).trim();
const DIMS = ["correctness", "tests"];

// The 1.5 adapter reads the session database with node:sqlite (Node 22.13+ without flags).
const noSqlite = await import("node:sqlite").then(() => false, () => "node:sqlite unavailable (Node < 22.13)");
const ctest = (name, fn) => test(name, { skip: noSqlite }, fn);

test("T3 discovery keeps runtime and profile together and respects explicit paths", () => {
  const home = path.join(tmp, "managed-t3-home");
  const standard = installationRoots({}, home);
  const runtime = path.relative(path.join(home, ".t3"), standard.runtime);
  const custom = path.join(home, ".t3-custom");
  fs.mkdirSync(standard.runtime, { recursive: true });
  const fakeInstall = root => {
    const release = path.join(root, "1.4.0");
    fs.mkdirSync(release, { recursive: true });
    fs.writeFileSync(path.join(release, "agy_acp_server.par"), "fixture", { mode: 0o700 });
  };
  fakeInstall(path.join(custom, runtime));
  const customProfiles = path.join(custom, "userdata", "providers", "antigravity");
  fs.mkdirSync(path.join(customProfiles, "one", "antigravity-acp"), { recursive: true });
  const review = planForInstallation({ policy: basePolicy, author: "codex", dimensions: ["security", "tests"], paths: ["src/a.ts"], usage: null }, home);
  assert.equal(review.hosts.antigravity.budget.layout, "par");
  assert.equal(review.hosts.antigravity.budget.estimatedTurns, 2);
  assert.deepEqual(installationRoots({}, home), {
    runtime: path.join(custom, runtime),
    profiles: path.join(custom, "userdata", "providers", "antigravity"),
  });
  assert.equal(installationRoots({ profile_root: "/explicit" }, home).runtime, standard.runtime);
  assert.equal(installationRoots({ runtime_root: "/explicit" }, home).profiles, standard.profiles);
  fakeInstall(standard.runtime);
  assert.equal(installationRoots({}, home).profiles, customProfiles);
  fs.mkdirSync(path.join(standard.profiles, "one", "antigravity-acp"), { recursive: true });
  assert.deepEqual(installationRoots({}, home), standard);
  fs.mkdirSync(path.join(standard.profiles, "two", "antigravity-acp"), { recursive: true });
  assert.equal(installationRoots({}, home).profiles, customProfiles);
});

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cross-review-agy-test-")));
  repo = path.join(tmp, "repo");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "src/a.ts"), "export const a = 1;\nexport const b = a + 1;\n");
  fs.writeFileSync(path.join(repo, "src/b.ts"), "export const c = 3;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  rev = git("rev-parse", "HEAD");
  runtimeRoot = path.join(tmp, "runtime", "versions");
  for (const v of ["1.2.0", "1.10.0"]) {
    fs.mkdirSync(path.join(runtimeRoot, v), { recursive: true });
    // .par is not a loadable module name for node: a tiny sh launcher execs the stub.
    fs.writeFileSync(path.join(runtimeRoot, v, "agy_acp_server.par"), `#!/bin/sh\nexec '${process.execPath}' '${path.join(HERE, "fixtures", "fake-agy.mjs")}' "$@"\n`);
    fs.chmodSync(path.join(runtimeRoot, v, "agy_acp_server.par"), 0o755);
  }
  // 1.5 "cli" layout: release-id directories with .install-complete.json naming the executable.
  cliRoot = path.join(tmp, "cli-runtime", "versions");
  const launcher = `#!/bin/sh\nexec '${process.execPath}' --no-warnings '${path.join(HERE, "fixtures", "fake-agy.mjs")}' "$@"\n`;
  const rel = (dir, rec, exe = "antigravity", body = launcher) => {
    const d = path.join(cliRoot, dir);
    fs.mkdirSync(d, { recursive: true });
    if (body !== null) { fs.writeFileSync(path.join(d, exe), body); fs.chmodSync(path.join(d, exe), 0o755); }
    fs.writeFileSync(path.join(d, ".install-complete.json"), JSON.stringify({ releaseId: dir, executable: { name: exe, bytes: Buffer.byteLength(body ?? "") }, ...rec }));
  };
  rel("aaa-new", { version: "1.5.18" });
  rel("bbb-old", { version: "1.5.2" });
  rel("ccc-badsize", { version: "9.9.1", executable: { name: "antigravity", bytes: 1 } });
  rel("ddd-badname", { version: "9.9.2", executable: { name: "../antigravity", bytes: 1 } }, "x");
  rel("eee-noversion", { version: "../9" });
  rel("fff-symlink", { version: "9.9.3" }, "antigravity", null);
  fs.symlinkSync(path.join(cliRoot, "aaa-new", "antigravity"), path.join(cliRoot, "fff-symlink", "antigravity"));
  rel("ggg-nobytes", { version: "9.9.4", executable: { name: "antigravity" } });
  rel("hhh-strbytes", { version: "9.9.5", executable: { name: "antigravity", bytes: String(Buffer.byteLength(launcher)) } });
  // A symlinked version directory (pointing outside versions/) and a symlinked install record are never used.
  const outside = path.join(tmp, "outside-rel");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "antigravity"), launcher); fs.chmodSync(path.join(outside, "antigravity"), 0o755);
  fs.writeFileSync(path.join(outside, ".install-complete.json"), JSON.stringify({ version: "9.9.6", executable: { name: "antigravity", bytes: Buffer.byteLength(launcher) } }));
  fs.symlinkSync(outside, path.join(cliRoot, "iii-dirlink"));
  fs.mkdirSync(path.join(cliRoot, "jjj-reclink"));
  fs.writeFileSync(path.join(cliRoot, "jjj-reclink", "antigravity"), launcher); fs.chmodSync(path.join(cliRoot, "jjj-reclink", "antigravity"), 0o755);
  fs.symlinkSync(path.join(outside, ".install-complete.json"), path.join(cliRoot, "jjj-reclink", ".install-complete.json"));
  // .par fallback: a non-numeric directory name and a symlinked .par are never candidates.
  fs.mkdirSync(path.join(cliRoot, "old"));
  fs.writeFileSync(path.join(cliRoot, "old", "agy_acp_server.par"), launcher); fs.chmodSync(path.join(cliRoot, "old", "agy_acp_server.par"), 0o755);
  fs.mkdirSync(path.join(cliRoot, "9.9.7"));
  fs.symlinkSync(path.join(outside, "antigravity"), path.join(cliRoot, "9.9.7", "agy_acp_server.par"));
  fs.mkdirSync(path.join(cliRoot, "1.4.9"));
  fs.writeFileSync(path.join(cliRoot, "1.4.9", "agy_acp_server.par"), launcher);
  fs.chmodSync(path.join(cliRoot, "1.4.9", "agy_acp_server.par"), 0o755);
  profileAcp = path.join(tmp, "profiles", "p1", "antigravity-acp");
  fs.mkdirSync(profileAcp, { recursive: true });
  const p = JSON.parse(JSON.stringify(basePolicy));
  Object.assign(p.hosts.antigravity, { env_passthrough: ["FAKE_AGY"], timeout_sec: 400, turn_timeout_sec: 120, retry_timeout_sec: 90, runtime: { runtime_root: runtimeRoot, profile_root: path.join(tmp, "profiles"), expect_agent_version: null } });
  Object.assign(p.hosts.antigravity.par_layout, { turn_timeout_sec: 120, retry_timeout_sec: 90 });
  policyPath = path.join(tmp, "policy.json");
  fs.writeFileSync(policyPath, JSON.stringify(p));
  diffPath = path.join(tmp, "pr.patch");
  fs.writeFileSync(diffPath, "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,2 @@\n export const a = 1;\n+export const b = a + 1;\n");
  briefPath = path.join(tmp, "brief.md");
  fs.writeFileSync(briefPath, "Review the change.\n");
});
after(() => { delete process.env.FAKE_AGY; fs.rmSync(tmp, { recursive: true, force: true }); });

const policy = (over = {}) => { const p = JSON.parse(fs.readFileSync(policyPath, "utf8")); Object.assign(p.hosts.antigravity, over); return p; };
// Overrides for the <= 1.4 "par" fixture runtime go into par_layout (layoutConfig puts it over the top level).
const par = (over) => ({ par_layout: { ...policy().hosts.antigravity.par_layout, ...over } });
let n = 0;
const go = async (fake = {}, over = {}, extra = {}) => {
  process.env.FAKE_AGY = JSON.stringify(fake);
  return runReview({ host: "antigravity", repo, rev, diff: diffPath, scope: ["src/a.ts", "src/b.ts"], context: [], checklist: [], brief: briefPath, out: path.join(tmp, `out-${n++}`), dimensions: DIMS, ...extra }, policy(over), policyPath);
};
const withheld = (ev, re) => {
  assert.equal(ev.status, "incomplete");
  assert.equal(ev.review, null);
  assert.match(ev.incompleteReasons.join("\n"), re);
};

test("happy path (<= 1.4 par): one turn per group, contiguous ids, proxy model per turn, session files and isolation cleaned", async () => {
  const ev = await go();
  assert.equal(ev.status, "complete", ev.incompleteReasons.join());
  assert.deepEqual(ev.review.findings.map((f) => f.id), ["A1", "A2"]);
  // The par runtime keeps the per-group split (300 s proxy first-byte wall): par_layout groups, not the top level's [].
  assert.deepEqual(ev.extra.groups, [["correctness"], ["tests"]]);
  assert.ok(ev.attempts.every((a) => a.proxyModels.length === 1));
  assert.equal(ev.reported.model, "gemini-4-neon");
  assert.equal(ev.isolation.runtime, "1.10.0"); // highest version, not directory order (A31)
  assert.equal(ev.isolation.antigravityAcpLink, profileAcp);
  assert.equal(Object.hasOwn(ev.isolation, "signInStorage"), false);
  assert.deepEqual(ev.extra.sessionCleanup.removed.sort(), ["11111111-1111-4111-8111-111111111111.db", "11111111-1111-4111-8111-111111111111.meta"]);
  assert.equal(fs.existsSync(ev.isolation.geminiHome), false);
  assert.ok(ev.extra.process.signals.every((s) => s.sig === undefined || s.why === "child alive"));
});

test("a turn ending in a fatal condition withholds the review even when its text is schema-valid (X1/A11)", async () => {
  withheld(await go({ stopReason: { 1: "cancelled" } }), /stop_reason:group:tests:cancelled/);
  withheld(await go({ stderrLine: { 0: "E1126 agent.go:1] RESOURCE_EXHAUSTED quota" } }), /agent_error:group:correctness/);
  withheld(await go({ stderrLine: { 0: "Proxy failed to connect to CCPA API" } }), /upstream_502:group:correctness/);
  withheld(await go({ error: { 1: "boom" } }), /prompt_error:group:tests:boom/);
  withheld(await go({ stderrLine: { 0: "Open the following link to authenticate the ACP server: https://accounts.google.com/x" } }), /auth_required/);
});

test("the corrective retry is checked for fatal conditions too (X1)", async () => {
  const ev = await go({ invalid: [0], stopReason: { 1: "cancelled" } });
  withheld(ev, /stop_reason:group:correctness:retry:cancelled/);
});

test("every turn needs a matching proxy model line (X4)", async () => {
  withheld(await go({ noProxy: [0, 1] }), /proxy_model_unconfirmed:group:correctness/);
  withheld(await go({ noProxy: [1] }), /proxy_model_unconfirmed:group:tests/);
  withheld(await go({ proxyModel: "gemini-4-lite-high" }), /proxy_model_mismatch:gemini-4-lite-high/);
});

test("tool audit uses the full rawInput and tool_call_update titles (A5)", async () => {
  // A long path that only escapes after the first 500 characters.
  withheld(await go({ longEscape: true }), /tool_read_outside_snapshot/);
  withheld(await go({ updateTitle: { 1: "run_command" } }), /non_view_file_tool_calls:1/);
});

test("ids continue across turns; a turn restarting at A1 is rejected (A13)", async () => {
  const ev = await go({ restartIds: true });
  withheld(ev, /schema_invalid_after_retry:group:tests/);
  assert.match(JSON.stringify(ev.attempts.map((a) => a.validation)), /findings\[0\]\.id should be A2/);
});

test("large scope is split into file chunks per turn (operator 5)", async () => {
  const ev = await go({}, par({ max_files_per_turn: 1 }));
  assert.equal(ev.status, "complete", ev.incompleteReasons.join());
  assert.equal(ev.attempts.length, 4);
  assert.deepEqual(ev.attempts.map((a) => a.label), ["group:correctness:files1/2", "group:correctness:files2/2", "group:tests:files1/2", "group:tests:files2/2"]);
  assert.deepEqual(ev.review.findings.map((f) => `${f.id} ${f.loc}`), ["A1 src/a.ts:1", "A2 src/b.ts:1", "A3 src/a.ts:1", "A4 src/b.ts:1"]);
});

test("spawn failure and an early server exit fail fast instead of waiting for the RPC timeout (A14)", async () => {
  const bad = path.join(tmp, "bad-runtime", "versions", "9.9.9");
  fs.mkdirSync(bad, { recursive: true });
  // Discovered (regular, executable) but cannot start: its interpreter does not exist.
  fs.writeFileSync(path.join(bad, "agy_acp_server.par"), "#!/nonexistent/cross-review-interpreter\n");
  fs.chmodSync(path.join(bad, "agy_acp_server.par"), 0o755);
  const t0 = Date.now();
  const ev = await go({}, { runtime: { ...policy().hosts.antigravity.runtime, runtime_root: path.dirname(bad) } });
  withheld(ev, /spawn_error/);
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  const t1 = Date.now();
  withheld(await go({ exitAfter: "initialize" }), /fatal:agent exited|authenticate_failed:agent exited/);
  assert.ok(Date.now() - t1 < 15_000, `took ${Date.now() - t1} ms`);
});

test("stopGroup: after exit only members started between spawn and exit are signalled, by pid (A6/X3)", async () => {
  const kills = [];
  const spawnedAt = Date.now() - 10_000, exitAt = Date.now() - 1000;
  const base = { pid: 4242, spawnedAt, exitedAt: () => exitAt, exited: () => true, waitExit: async () => {}, kill: (p, s) => kills.push([p, s]), sleep: async () => {} };
  const log = await stopGroup({ ...base, members: () => [] });
  assert.deepEqual(kills, []);
  assert.equal(log[0].skipped, "no live group member after exit");
  // A bare numeric match, or a replacement group started after the exit: never signalled.
  await stopGroup({ ...base, members: () => [99] });
  await stopGroup({ ...base, members: () => [{ pid: 99, startMs: exitAt + 5000 }] });
  assert.deepEqual(kills, []);
  await stopGroup({ ...base, members: () => [{ pid: 99, startMs: spawnedAt + 2000 }] });
  assert.deepEqual(kills, [[99, "SIGTERM"], [99, "SIGKILL"]]);
  // While the child is not reaped it holds the group: signalling the group is safe without ps.
  const k2 = [];
  let alive = true;
  await stopGroup({ ...base, exited: () => !alive, waitExit: async () => {}, kill: (p, s) => { k2.push([p, s]); if (s === "SIGTERM") alive = false; }, members: () => [] });
  assert.deepEqual(k2, [[-4242, "SIGTERM"]]);
});

test("an unterminated last stderr line is flushed and checked before the review is accepted (X1/A11)", async () => {
  withheld(await go({ trailingStderr: "E1126 agent.go:9] RESOURCE_EXHAUSTED: quota exceeded" }), /agent_error:stderr/);
  withheld(await go({ trailingStderr: "Proxy failed to connect to CCPA API" }), /upstream_502:stderr outside a turn/);
});

test("an upstream 5xx before the first turn (during session setup) is never absorbed by a later turn (A55)", async () => {
  withheld(await go({ splitStderr: ["System step error (HTTP 502)", "\n"] }), /upstream_502:stderr outside a turn \(1\)/);
});

test("server exit classification: only the signal we sent to the live group after cleanup started is ours (X12)", async () => {
  const pid = 4242, sent = [{ sig: "SIGTERM", target: -pid, why: "child alive" }];
  assert.equal(exitReason({ exitInfo: { code: null, signal: "SIGTERM", wall: 200 }, cleanupStartedWall: 100, signals: sent, pid }), null);
  // Crash before cleanup, followed by our SIGTERM to a leftover descendant: still the agent's crash.
  assert.match(exitReason({ exitInfo: { code: null, signal: "SIGSEGV", wall: 50 }, cleanupStartedWall: 100, signals: [{ sig: "SIGTERM", target: 999 }], pid }), /agent_exit_signal:SIGSEGV \(before cleanup: crash\)/);
  assert.match(exitReason({ exitInfo: { code: null, signal: "SIGTERM", wall: 50 }, cleanupStartedWall: 100, signals: sent, pid }), /before cleanup/);
  // A different signal during cleanup is not ours either.
  assert.match(exitReason({ exitInfo: { code: null, signal: "SIGABRT", wall: 200 }, cleanupStartedWall: 100, signals: sent, pid }), /agent_exit_signal:SIGABRT$/);
  assert.equal(exitReason({ exitInfo: { code: 3, signal: null, wall: 200 }, cleanupStartedWall: 100, signals: [], pid }), "agent_exit_nonzero:3");
  // End to end: the server kills itself with SIGABRT when stdin closes (during cleanup, a signal we never sent).
  withheld(await go({ signalOnStdinEnd: "SIGABRT" }), /agent_exit_signal:SIGABRT/);
});

test("an incomplete run keeps the accepted turns as reviewIfIncomplete, like the other adapters", async () => {
  const ev = await go({ stopReason: { 1: "cancelled" } });
  withheld(ev, /stop_reason:group:tests:cancelled/);
  assert.deepEqual(ev.reviewIfIncomplete.findings.map((f) => f.id), ["A1"]);
  assert.equal(ev.reviewIfIncomplete.coverage.correctness, "checked");
  assert.match(ev.reviewIfIncomplete.coverage.tests, /^n\/a:not reviewed/);
});

test("~-prefixed tool paths are outside the snapshot (A47)", async () => {
  const ev = await go({ readPath: { 0: "~/.codex/auth.json" } });
  withheld(ev, /tool_read_outside_snapshot:1/);
  assert.deepEqual(ev.toolAudit.outsideSnapshot, ["~/.codex/auth.json"]);
});

test("the total budget scales with the planned turns, with a floor and a cap (A63)", async () => {
  assert.deepEqual(totalBudget({ per_turn_budget_sec: 180, max_total_sec: 3600 }, 16, 1_500_000), { totalMs: 2_880_000, perTurnSec: 180, floorSec: 1200, capSec: 3600, capped: false });
  assert.equal(totalBudget({ per_turn_budget_sec: 180, max_total_sec: 3600 }, 30, 1).totalMs, 3_600_000);
  assert.equal(totalBudget({ per_turn_budget_sec: 180, max_total_sec: 3600 }, 30, 1).capped, true);
  assert.equal(totalBudget({}, 16, 1_500_000).totalMs, 1_500_000);
  // A63: a 1-turn run is never squeezed below one turn's timeout (was 180 s; 89 s made turn 0 time out before it ran).
  // Floor precedence (A69): min_total_sec, else turn_timeout_sec, else TURN_DEFAULTS.turn_timeout_sec (1200 s since r7).
  assert.equal(totalBudget({ per_turn_budget_sec: 180, max_total_sec: 3600, turn_timeout_sec: 700 }, 1, 1).totalMs, 700_000);
  assert.equal(totalBudget({ per_turn_budget_sec: 180, max_total_sec: 3600, turn_timeout_sec: 700, min_total_sec: 900 }, 1, 1).totalMs, 900_000);
  assert.equal(totalBudget({ per_turn_budget_sec: 89, max_total_sec: 3600 }, 1, 1).totalMs, 1_200_000);
  assert.equal(totalBudget({ per_turn_budget_sec: 180, min_total_sec: 900, max_total_sec: 3600 }, 2, 1).totalMs, 900_000);
  assert.equal(totalBudget({ per_turn_budget_sec: 180, min_total_sec: 900, max_total_sec: 700 }, 2, 1).totalMs, 700_000);
  const ev = await go({}, par({ per_turn_budget_sec: 100, max_total_sec: 1000, min_total_sec: 150 }));
  assert.equal(ev.status, "complete", ev.incompleteReasons.join());
  assert.equal(ev.timeoutMs, 200_000); // 2 turns x 100 s
  const ev2 = await go({}, par({ per_turn_budget_sec: 30, max_total_sec: 1000 }));
  assert.equal(ev2.status, "complete", ev2.incompleteReasons.join());
  assert.equal(ev2.timeoutMs, 600_000); // floor: par_layout min_total_sec (600, from the shipped policy), not turn_timeout_sec
  // Top-level values do not reach the par runtime (r7): only par_layout does.
  assert.equal((await go({}, { per_turn_budget_sec: 100, min_total_sec: 150 })).timeoutMs, 600_000);
  // Without min_total_sec / turn_timeout_sec the floor is TURN_DEFAULTS.turn_timeout_sec (1200 s).
  assert.equal(totalBudget({ per_turn_budget_sec: 100 }, 1, 1).totalMs, TURN_DEFAULTS.turn_timeout_sec * 1000);
});

test("the per-turn timeout comes from the runtime layout: par_layout for <= 1.4, the top level for 1.5 (r7)", async () => {
  // A turn budget below 60 s is refused before the prompt (total_timeout_before), so a 1 s turn timeout shows
  // which value the run used. par: par_layout's value applies, the top-level one does not.
  withheld(await go({}, par({ turn_timeout_sec: 1 })), /total_timeout_before:group:correctness/);
  assert.equal((await go({}, { turn_timeout_sec: 1 })).status, "complete");
});

test("layouts (r7): 1.5 cli runs one turn up to 32 files / 400 KB; <= 1.4 par keeps the per-group 8-file / 120 KB split", () => {
  const dims = ["security", "correctness", "tests", "contract_docs"];
  const files = (n, bytes = 1000) => Array.from({ length: n }, (_, i) => ({ path: `f${i}`, bytes, kind: "scope" }));
  const cli = layoutConfig(basePolicy.hosts.antigravity, "cli");
  assert.equal(cli, basePolicy.hosts.antigravity);
  assert.deepEqual(runTurns(cli, dims, files(32)).turns.map((t) => t.label), ["group:security+correctness+tests+contract_docs"]);
  assert.equal(runTurns(cli, dims, files(33)).turns.length, 2);
  assert.equal(runTurns(cli, dims, files(4, 150_000)).turns.length, 2); // 600 KB > 400 KB
  // The shipped budget for one cli turn: min_total_sec 1200 (per_turn_budget_sec 600 x 1 is below the floor).
  assert.deepEqual(totalBudget(cli, 1, 1), { totalMs: 1_200_000, perTurnSec: 600, floorSec: 1200, capSec: 3600, capped: false });
  assert.equal(cli.turn_timeout_sec, 1200);
  const parCfg = layoutConfig(basePolicy.hosts.antigravity, "par");
  assert.equal(runTurns(parCfg, dims, files(32)).turns.length, 3 * 4);
  assert.equal(parCfg.turn_timeout_sec, 600);
  assert.equal(parCfg.retry_timeout_sec, 280);
  // Code defaults: a policy without the keys still gets one cli turn up to 32 files, and the par split.
  assert.equal(runTurns({}, dims, files(32)).turns.length, 1);
  assert.equal(runTurns({}, dims, files(33)).turns.length, 2);
  assert.equal(runTurns(layoutConfig({}, "par"), dims, files(9)).turns.length, 3 * 2);
  assert.deepEqual(layoutConfig({ max_files_per_turn: 99 }, "par").max_files_per_turn, PAR_LAYOUT_DEFAULTS.max_files_per_turn);
  assert.equal(layoutConfig({ par_layout: { max_files_per_turn: 2 } }, "par").max_files_per_turn, 2);
});

test("plan() estimates Antigravity turns like the adapter (leftover group, byte chunks) and warns only when antigravity reviews (A63/A65/A66)", () => {
  const dims = ["security", "correctness", "tests", "contract_docs", "portability"];
  const files = Array.from({ length: 23 }, (_, i) => ({ path: `f${i}.mjs`, bytes: 20_000 }));
  const scopeFiles = files.map((f) => ({ ...f, kind: "scope" }));
  for (const layout of ["cli", "par"]) {
    const hp = layoutConfig(basePolicy.hosts.antigravity, layout);
    const nGroups = layout === "par" ? 4 : 1; // par: portability is the leftover group; cli: one group
    const actual = runTurns(hp, dims, scopeFiles).turns.length;
    const p = plan({ policy: basePolicy, author: "claude", dimensions: dims, paths: files.map((f) => f.path), usage: null, files, antigravityLayout: layout });
    assert.equal(p.hosts.antigravity.budget.estimatedTurns, actual, layout);
    assert.equal(p.hosts.antigravity.budget.layout, layout);
    // r4 (par): 23 files of 20 KB, 6 per 120 KB chunk -> 4 chunks x 4 groups = 16 turns; cli: 20 per 400 KB -> 2.
    assert.equal(actual, nGroups * Math.ceil(23 / Math.floor(hp.max_bytes_per_turn / 20_000)), layout);
    // Without sizes the estimate is the lower bound by file count (still including the leftover group).
    const lb = plan({ policy: basePolicy, author: "claude", dimensions: dims, paths: files.map((f) => f.path), usage: null, antigravityLayout: layout });
    assert.equal(lb.hosts.antigravity.budget.estimatedTurns, nGroups * Math.ceil(23 / hp.max_files_per_turn), layout);
  }
  // The default estimate is the 1.5 cli layout.
  assert.equal(plan({ policy: basePolicy, author: "claude", dimensions: dims, paths: files.map((f) => f.path), usage: null, files }).hosts.antigravity.budget.estimatedTurns, 2);
  // A66: plan() itself carries the cap warning ...
  const many = Array.from({ length: 200 }, (_, i) => `f${i}.js`);
  const big = plan({ policy: basePolicy, author: "claude", dimensions: ["security", "correctness", "tests"], paths: many, usage: null });
  assert.match(big.warnings.join(), /antigravity: about \d+ turns .* exceeds max_total_sec 3600/);
  assert.match(big.hosts.antigravity.budget.warning, /exceeds max_total_sec/);
  // ... A65: but not when antigravity is the author.
  const own = plan({ policy: basePolicy, author: "antigravity", dimensions: ["security", "correctness", "tests"], paths: many, usage: null });
  assert.equal(own.hosts.antigravity.decision, "excluded");
  assert.equal(own.hosts.antigravity.budget, undefined);
  assert.ok(!own.warnings.some((w) => /^antigravity:/.test(w)), own.warnings.join());
});

test("re-review speed knob: a small re-review runs one group per file chunk; large diffs and the knob off keep the groups", () => {
  const dims = ["security", "correctness", "tests", "contract_docs", "portability"];
  // The knob matters only for a layout with groups: the <= 1.4 par layout.
  const hp = layoutConfig(basePolicy.hosts.antigravity, "par");
  const files = Array.from({ length: 10 }, (_, i) => ({ path: `f${i}`, bytes: 1000, kind: "scope" }));
  assert.equal(hp.rereview_single_group, true);
  const small = runTurns(hp, dims, files, { rereview: true, diffBytes: 50_000 });
  assert.deepEqual(small.groups, [dims]);
  assert.equal(small.turns.length, 2); // 10 files / 8 per turn
  assert.equal(runTurns(hp, dims, files, { rereview: false, diffBytes: 50_000 }).turns.length, 8);
  assert.equal(runTurns(hp, dims, files, { rereview: true, diffBytes: 500_000 }).turns.length, 8);
  assert.equal(runTurns({ ...hp, rereview_single_group: false }, dims, files, { rereview: true, diffBytes: 1 }).turns.length, 8);
  const p = plan({ policy: basePolicy, author: "claude", dimensions: dims, paths: files.map((f) => f.path), usage: null, files, rereview: true, diffBytes: 50_000, antigravityLayout: "par" });
  assert.equal(p.hosts.antigravity.budget.estimatedTurns, 2);
  assert.match(p.hosts.antigravity.budget.singleGroup, /re-review/);
  // singleGroup is shown only when the collapse applied (A68): not for a large diff, the knob off, or one natural group.
  const big = plan({ policy: basePolicy, author: "claude", dimensions: dims, paths: files.map((f) => f.path), usage: null, files, rereview: true, diffBytes: 500_000, antigravityLayout: "par" });
  assert.equal(big.hosts.antigravity.budget.singleGroup, undefined);
  const off = { ...basePolicy, hosts: { ...basePolicy.hosts, antigravity: { ...hp, rereview_single_group: false } } };
  assert.equal(plan({ policy: off, author: "claude", dimensions: dims, paths: files.map((f) => f.path), usage: null, files, rereview: true, diffBytes: 1, antigravityLayout: "par" }).hosts.antigravity.budget.singleGroup, undefined);
  const oneGroup = hp.groups.find((g) => g.length > 1);
  assert.equal(plan({ policy: basePolicy, author: "claude", dimensions: oneGroup, paths: files.map((f) => f.path), usage: null, files, rereview: true, diffBytes: 1, antigravityLayout: "par" }).hosts.antigravity.budget.singleGroup, undefined);
});

test("a non-zero server exit after the last prompt invalidates the review (X12)", async () => {
  withheld(await go({ exitCode: 17 }), /agent_exit_nonzero:17/);
});

test("ACP runtime isolation paths: permission requests rejected, unexpected client RPCs, .meta cwd guard (A46)", async () => {
  const perm = await go({ permission: [0] });
  assert.equal(perm.status, "complete", perm.incompleteReasons.join());
  assert.match(perm.warnings.join(), /permission requests rejected \(reject_once\): 1/);
  withheld(await go({ clientRpc: { 0: "fs/read_text_file" } }), /unexpected_client_requests:1/);
  const meta = await go({ metaCwd: "/somewhere/else" });
  assert.equal(meta.extra.sessionCleanup.skipped, ".meta cwd differs from runner cwd");
  assert.deepEqual(meta.extra.sessionCleanup.removed, []);
});

test("stderr redaction and auth detection work across chunk boundaries (A9)", async () => {
  const ev = await go({ splitStderr: ["token ya29.AAAAAAAA", "BBBBBBBBBB done\n"] });
  assert.equal(ev.status, "complete", ev.incompleteReasons.join());
  const log = fs.readFileSync(path.join(tmp, `out-${n - 1}`, "raw", "antigravity-stderr.log"), "utf8");
  assert.ok(!log.includes("BBBBBBBBBB"), "second half of a split token leaked");
  withheld(await go({ splitStderr: ["Open the following link to auth", "enticate the ACP server: https://x\n"] }), /auth_required/);
});

test("planTurns and findRuntime", () => {
  const files = [{ path: "a", bytes: 10 }, { path: "b", bytes: 10 }, { path: "c", bytes: 500 }];
  assert.deepEqual(planTurns([["x"]], files, {}).map((t) => t.files), [null]);
  assert.deepEqual(planTurns([["x"]], files, { maxBytes: 100 }).map((t) => t.files), [["a", "b"], ["c"]]);
  assert.deepEqual(planTurns([["x"], ["y"]], files, { maxFiles: 2 }).map((t) => t.label), ["group:x:files1/2", "group:x:files2/2", "group:y:files1/2", "group:y:files2/2"]);
  assert.equal(findRuntime(runtimeRoot).version, "1.10.0");
  assert.match(findRuntime("/nowhere/{platform}-{arch}/v").root, new RegExp(`${process.platform}-${process.arch}`));
});

// ---------------------------------------------------------------- 1.5 "cli" runtime layout
const goCli = (fake = {}, over = {}, extra = {}) => go(fake, { runtime: { ...policy().hosts.antigravity.runtime, runtime_root: cliRoot }, ...over }, extra);
// Two cli turns (explicit groups) for the per-turn checks; the shipped cli policy runs one turn.
const goCli2 = (fake = {}, over = {}) => goCli(fake, { groups: [["correctness"], ["tests"]], ...over });
// For runs whose generation row never comes: the adapter still waits its full 10 s, on a clock that moves 2 s with
// each 200 ms poll of that wait. Nothing in the adapter can be set to shorten it.
const fastWait = async (run) => {
  const { now } = Date, { setTimeout: timer } = globalThis;
  let skipped = 0, first, last, woke;
  Date.now = () => now() + skipped;
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms !== 200) return timer(fn, ms, ...args);
    last = Date.now(); first ??= last; skipped += 2000;
    return timer(() => { woke = Date.now(); fn(...args); }, ms);
  };
  try {
    const ev = await run();
    assert.ok(woke - first >= 8000 && last - first < 10_000, `the wait was not 10 s: ${last - first}..${woke - first} ms`);
    return ev;
  } finally { Date.now = now; globalThis.setTimeout = timer; }
};

ctest("cli layout: findRuntime reads .install-complete.json, picks the highest valid version, skips bad records", () => {
  const r = findRuntime(cliRoot);
  assert.equal(r.version, "1.5.18");
  assert.equal(r.layout, "cli");
  assert.equal(r.executable, path.join(cliRoot, "aaa-new", "antigravity"));
  // size mismatch, a path in the name, a non-numeric version and a symlinked executable are never candidates
  assert.deepEqual(r.candidates.sort(), ["1.4.9 (par)", "1.5.18 (cli)", "1.5.2 (cli)"]);
  assert.equal(findRuntime(runtimeRoot).layout, "par");
  assert.deepEqual(launchArgs("par", { geminiHome: "/h", logFile: "/l" }), []);
  assert.deepEqual(launchArgs("cli", { geminiHome: "/h", logFile: "/l" }), ["acp", "--gemini-dir", "/h", "--app-data-dir", "antigravity-acp", "--log-file", "/l", "--disable-telemetry"]);
});

ctest("cli layout: env drops inherited Antigravity variables, adds the update/browser guards, no harness path", () => {
  const env = buildEnv({ PATH: "/usr/bin", GEMINI_HOME: "/x", AGY_CLI_DISABLE_AUTO_UPDATE: "0", CHROME_CRASHPAD_PIPE_NAME: "p", GOOGLE_API_KEY: "k" }, { geminiHome: "/h", tmpDir: "/t", harness: "/hx", layout: "cli", shimDir: "/s" });
  assert.equal(env.GEMINI_HOME, "/h");
  assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, "1");
  assert.equal(env.PATH, `/s${path.delimiter}/usr/bin`);
  assert.equal(env.ANTIGRAVITY_HARNESS_PATH, undefined);
  assert.equal(env.CHROME_CRASHPAD_PIPE_NAME, undefined);
  assert.equal(env.GOOGLE_API_KEY, undefined);
  assert.equal(buildEnv({ PATH: "/usr/bin" }, { geminiHome: "/h", tmpDir: "/t", harness: "/hx" }).ANTIGRAVITY_HARNESS_PATH, "/hx");
});

test("cli env forces file sign-in only when the profile holds a token file; an inherited value never decides", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "sign-in-"));
  const opts = { geminiHome: "/h", tmpDir: "/t", harness: "/hx", layout: "cli", passthrough: ["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] };
  const forced = (o) => buildEnv({ PATH: "/usr/bin", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "0" }, { ...opts, ...o }).AGY_CLI_FORCE_FILE_TOKEN_STORAGE;
  assert.equal(usesFileSignIn(dir), false);
  assert.equal(forced({ fileSignIn: false }), undefined);
  for (const name of ["antigravity-oauth-token", "antigravity-oauth-token-unified"]) {
    fs.writeFileSync(path.join(dir, name), "x");
    assert.equal(usesFileSignIn(dir), true, name);
    fs.rmSync(path.join(dir, name));
  }
  assert.equal(forced({ fileSignIn: true }), "1");
  assert.equal(forced({ fileSignIn: true, layout: "par" }), undefined);
});

ctest("cli: a review works on a private copy, so T3's token file and profile never change (X1)", async () => {
  const token = path.join(profileAcp, "antigravity-oauth-token");
  fs.writeFileSync(token, "t3-sign-in");
  const listing = () => fs.readdirSync(profileAcp, { recursive: true }).sort();
  try {
    const before = listing();
    const ev = await goCli();
    assert.equal(ev.status, "complete", ev.incompleteReasons.join());
    assert.equal(ev.isolation.signInStorage, "private copy of the profile token file");
    assert.equal(ev.isolation.antigravityAcpLink, null);
    assert.equal(fs.readFileSync(token, "utf8"), "t3-sign-in");
    assert.deepEqual(listing(), before);
    assert.equal(fs.existsSync(ev.isolation.geminiHome), false);
  } finally { fs.rmSync(token, { force: true }); }
});

ctest("cli: a keyring review cannot delete a new T3 sign-in during authentication", async () => {
  const token = path.join(profileAcp, "antigravity-oauth-token");
  const before = fs.readdirSync(profileAcp, { recursive: true }).sort();
  try {
    const ev = await goCli({ arrivingSignIn: token });
    assert.equal(ev.status, "complete", ev.incompleteReasons.join());
    assert.equal(fs.readFileSync(token, "utf8"), "new-t3-sign-in");
    assert.equal(ev.isolation.signInStorage, "OS keyring");
    assert.equal(ev.isolation.antigravityAcpLink, null);
    assert.equal(fs.existsSync(ev.isolation.geminiHome), false);
  } finally { fs.rmSync(token, { force: true }); }
  assert.deepEqual(fs.readdirSync(profileAcp, { recursive: true }).sort(), before);
});

test("privateProfile copies only sign-in files with 0600 and removes the folder on dispose", () => {
  const src = fs.mkdtempSync(path.join(tmp, "profile-src-"));
  for (const name of ["antigravity-oauth-token", "settings.json", "mcp_oauth_tokens.json", "acp_token.json"]) fs.writeFileSync(path.join(src, name), name, { mode: 0o644 });
  fs.symlinkSync("/etc/hosts", path.join(src, "installation_id"));
  const dest = path.join(tmp, "private-a");
  const listeners = process.listenerCount("SIGTERM");
  const dispose = privateProfile(src, dest);
  assert.deepEqual(fs.readdirSync(dest).sort(), ["antigravity-oauth-token", "settings.json"]);
  assert.equal(fs.statSync(path.join(dest, "antigravity-oauth-token")).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dest).mode & 0o777, 0o700);
  dispose();
  assert.equal(fs.existsSync(dest), false);
  assert.equal(process.listenerCount("SIGTERM"), listeners);
  assert.ok(fs.existsSync(path.join(src, "antigravity-oauth-token")));
});

test("privateProfile leaves an interrupt to another listener and re-raises it only without one (A2)", () => {
  const src = fs.mkdtempSync(path.join(tmp, "profile-src-"));
  fs.writeFileSync(path.join(src, "antigravity-oauth-token"), "x");
  const mod = new URL("../adapters/antigravity.mjs", import.meta.url).href;
  const run = (dest, listener) => spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { existsSync } from "node:fs"; import { privateProfile } from ${JSON.stringify(mod)};
    let n = 0; ${listener ? 'process.on("SIGTERM", () => { n++; });' : ""}
    // The runtime may already be gone when the signal arrives: a failing kill must not escape (A3).
    privateProfile(${JSON.stringify(src)}, ${JSON.stringify(dest)}, () => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
    process.kill(process.pid, "SIGTERM");
    setTimeout(() => { console.log(n, existsSync(${JSON.stringify(dest)})); process.exit(0); }, 200);`], { encoding: "utf8" });
  const alone = run(path.join(tmp, "private-b"), false);
  assert.equal(alone.signal, "SIGTERM", alone.stderr);
  assert.equal(fs.existsSync(path.join(tmp, "private-b")), false);
  const shared = run(path.join(tmp, "private-c"), true);
  assert.equal(shared.stdout.trim(), "1 false", shared.stderr);
});

ctest("cli: interrupting a run kills the detached runtime before removing the token copy (X2/A1)", async () => {
  const token = path.join(profileAcp, "antigravity-oauth-token"), pidFile = path.join(tmp, "writer.pid");
  const tempDir = fs.mkdtempSync(path.join(tmp, "interrupt-"));
  fs.writeFileSync(token, "t3-sign-in");
  const args = { host: "antigravity", repo, rev, diff: diffPath, scope: ["src/a.ts", "src/b.ts"], context: [], checklist: [], brief: briefPath, out: path.join(tmp, "out-interrupt"), dimensions: DIMS };
  const pol = policy({ runtime: { ...policy().hosts.antigravity.runtime, runtime_root: cliRoot } });
  const mod = new URL("../lib/run.mjs", import.meta.url).href;
  const runner = spawn(process.execPath, ["--input-type=module", "-e", `import { runReview } from ${JSON.stringify(mod)}; await runReview(${JSON.stringify(args)}, ${JSON.stringify(pol)}, ${JSON.stringify(policyPath)});`],
    { env: { ...process.env, TMPDIR: tempDir, FAKE_AGY: JSON.stringify({ tokenWriter: pidFile }) }, stdio: "ignore" });
  const exited = new Promise((r) => runner.on("exit", (code, signal) => r(signal ?? code)));
  const copies = () => fs.readdirSync(tempDir, { recursive: true }).filter((f) => String(f).includes("antigravity-oauth-token"));
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const wait = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); return ok(); };
  let pid = 0;
  try {
    assert.ok(await wait(() => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, "utf8")) > 0 && copies().length === 1), "the runtime holds a token copy");
    pid = Number(fs.readFileSync(pidFile, "utf8"));
    runner.kill("SIGTERM");
    assert.equal(await exited, "SIGTERM");
    assert.ok(await wait(() => !alive(pid)), "the runtime is stopped");
    assert.deepEqual(copies(), []);
    assert.equal(fs.readFileSync(token, "utf8"), "t3-sign-in");
  } finally {
    runner.kill("SIGKILL");
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    fs.rmSync(token, { force: true });
    execFileSync("chmod", ["-R", "u+w", tempDir]); // an interrupted run leaves its read-only snapshot behind
  }
});

test("isAgy matches the 1.4 server, the 1.5 `antigravity acp` process and this run's executable", () => {
  assert.ok(isAgy("/r/versions/1.4.5/agy_acp_server.par"));
  assert.ok(isAgy("/Users/u/.t3/tools/antigravity-acp/darwin-arm64/versions/d10e/antigravity acp --gemini-dir /h"));
  assert.ok(isAgy("/opt/x/runtime-bin --worker", "/opt/x/runtime-bin"));
  assert.ok(!isAgy("/Applications/Antigravity.app/Contents/MacOS/Antigravity"));
  assert.ok(!isAgy("vim antigravity.md"));
});

ctest("a fresh native session may create its generation table after the first prompt", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const file = path.join(tmp, "initializing.db");
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE setup(id INTEGER)");
    assert.equal(await countGenerations(file), 0);
    db.exec("CREATE TABLE gen_metadata(data BLOB); INSERT INTO gen_metadata VALUES (NULL)");
    assert.equal(await countGenerations(file), 1);
  } finally { db.close(); }
});

ctest("session database decoding: generation model and display name, normalisation", () => {
  const v = (x) => { const o = []; while (x > 127) { o.push((x & 127) | 128); x = Math.floor(x / 128); } o.push(x); return Buffer.from(o); };
  const enc = (fs_) => Buffer.concat(fs_.map(([n, s]) => { const b = Buffer.isBuffer(s) ? s : Buffer.from(s); return Buffer.concat([v(n * 8 + 2), v(b.length), b]); }));
  const g = decodeGeneration(enc([[1, enc([[19, "gemini-4-neon"], [21, "Gemini 4 Neon (High)"]])]]));
  assert.deepEqual(g, { model: "gemini-4-neon", display: "Gemini 4 Neon (High)", normalized: "gemini-4-neon-high" });
  assert.equal(normalizeModelName("Gemini 4 Neon (XHigh)"), "gemini-4-neon-xhigh");
  assert.throws(() => decodeGeneration(enc([[2, "x"]])), /missing/);
  assert.throws(() => protoFields(Buffer.from([0x0a, 0x05, 0x61])), /truncated/);
});

ctest("cli layout happy path: one turn, argv, per-turn generation model, read_file audit, session files removed by workspace", async () => {
  const ev = await goCli({ steps: true });
  assert.equal(ev.status, "complete", ev.incompleteReasons.join());
  assert.equal(ev.extra.runtime.layout, "cli");
  assert.equal(ev.isolation.runtime, "1.5.18");
  // r7: one turn reviews every dimension on 1.5 (no first-byte wall).
  assert.deepEqual(ev.extra.groups, [DIMS]);
  assert.deepEqual(ev.attempts.map((a) => a.label), ["group:correctness+tests"]);
  assert.equal(ev.timeoutMs, 1_200_000);
  assert.deepEqual(ev.argv.slice(1, 6), ["acp", "--gemini-dir", ev.isolation.geminiHome, "--app-data-dir", "antigravity-acp"]);
  assert.deepEqual(ev.attempts.map((a) => a.generationModels), [["gemini-4-neon/gemini-4-neon-high"]]);
  const split = await goCli2({ steps: true });
  assert.equal(split.status, "complete", split.incompleteReasons.join());
  assert.deepEqual(split.attempts.map((a) => a.generationModels), [["gemini-4-neon/gemini-4-neon-high"], ["gemini-4-neon/gemini-4-neon-high"]]);
  assert.equal(ev.reported.model, "gemini-4-neon");
  assert.deepEqual(ev.toolAudit.nonViewFileCalls, []);
  assert.deepEqual(ev.toolAudit.callsWithoutAuditablePath, []);
  assert.equal(ev.extra.sessionCleanup.ownedBy, "session database workspace");
  assert.deepEqual(ev.extra.sessionCleanup.removed.sort(), ["11111111-1111-4111-8111-111111111111.db", "annotations/11111111-1111-4111-8111-111111111111.pbtxt"]);
  assert.equal(new Set(split.attempts.map(a => a.sessionId)).size, 2);
  for (const run of [ev, split]) {
    assert.deepEqual(run.extra.sessionCleanups.map(s => s.sessionId), run.attempts.map(a => a.sessionId));
    assert.ok(run.extra.sessionCleanups.every(s => s.removed.includes(s.sessionId + ".db")));
  }
  assert.equal(ev.extra.sessionMode, "default");
  assert.equal(fs.existsSync(ev.isolation.geminiHome), false);
});

ctest("cli layout: a renamed display name needs the pinned model id, a policy entry and the pinned level", async () => {
  const ok = await goCli({ genDisplay: "Gemini Neon (High)" });
  assert.equal(ok.status, "complete", ok.incompleteReasons.join());
  assert.deepEqual(ok.attempts.map((a) => a.generationModels), [["gemini-4-neon/gemini-neon-high"]]);
  withheld(await goCli({ genDisplay: "Gemini Neon (High)" }, { display_names: undefined }), /generation_model_mismatch:gemini-4-neon\/gemini-neon-high/);
  withheld(await goCli({ genDisplay: "Gemini Neon (Low)" }), /generation_model_mismatch:gemini-4-neon\/gemini-neon-low/);
  withheld(await goCli({ genDisplay: "Gemini Neon" }), /generation_model_mismatch:gemini-4-neon\/gemini-neon$/);
  withheld(await goCli({ genDisplay: "Gemini Carbon (High)" }), /generation_model_mismatch:gemini-4-neon\/gemini-carbon-high/);
  withheld(await goCli({ genModel: "gemini-5-neon", genDisplay: "Gemini Neon (High)" }), /generation_model_mismatch:gemini-5-neon\/gemini-neon-high/);
});

ctest("cli layout: a turn without a generation record, a different model or level, or no database -> incomplete", async () => {
  withheld(await fastWait(() => goCli2({ noGen: [1] })), /model_unconfirmed:group:tests/);
  withheld(await fastWait(() => goCli({ noGen: [0] })), /model_unconfirmed:group:correctness\+tests/);
  withheld(await goCli({ genDisplay: "Gemini 4 Neon (Low)" }), /generation_model_mismatch:gemini-4-neon\/gemini-4-neon-low/);
  withheld(await goCli({ genModel: "gemini-3.8-flash" }), /generation_model_mismatch:gemini-3\.8-flash/);
  withheld(await fastWait(() => goCli2({ noGen: [0, 1] })), /model_unconfirmed:group:correctness/);
  const nodb = await fastWait(() => goCli({ noDb: true }));
  withheld(nodb, /model_unconfirmed:.*session database missing/);
  assert.equal(nodb.extra.sessionCleanup.skipped, ".meta and session database missing");
});

ctest("cli layout: a generation row flushed after the reply is waited for", async () => {
  const ev = await goCli({ flushMs: 1000 });
  assert.equal(ev.status, "complete", ev.incompleteReasons.join());
  assert.deepEqual(ev.attempts.map((a) => a.generationModels), [["gemini-4-neon/gemini-4-neon-high"]]);
});

ctest("cli layout: a late generation of one turn never confirms a later turn without its own (X27/A76)", async () => {
  const split = goCli2;
  const ev = await fastWait(() => split({ lateGen: true, noGen: [1] }));
  withheld(ev, /model_unconfirmed:/);
  assert.ok(ev.incompleteReasons.includes(`model_unconfirmed:${ev.attempts[1].label}`));
  assert.equal(ev.attempts[0].generationModels.length, 2);
  assert.deepEqual(ev.attempts[1].generationModels, []);
  assert.equal((await split({ lateGen: true })).status, "complete");

  const retry = await fastWait(() => goCli({ invalid: [0], lateGen: true, noGen: [1] }));
  withheld(retry, /model_unconfirmed:.*:retry/);
  assert.notEqual(retry.attempts[0].sessionId, retry.attempts[1].sessionId);
  assert.equal((await goCli({ invalid: [0] })).status, "complete");
  withheld(await split({ repeatId: true }), /session id missing, invalid or reused/);
  withheld(await split({ lateGen: true, lateWrongModel: true }), /generation_model_mismatch:other/);
  withheld(await split({ foreignChunk: 1 }), /session_update_id_mismatch/);
});

ctest("cli layout: tool audit keeps a call's name across title-only updates, and refuses idless or nameless-then-renamed calls (X29/A78)", async () => {
  const ok = await goCli({ updateTitle: { 0: "File a.ts" } });
  assert.equal(ok.status, "complete", ok.incompleteReasons.join());
  withheld(await goCli({ idless: { 0: true } }), /tool_calls_without_id:1/);
  withheld(await goCli({ namelessSteps: { 0: true } }), /unauditable_tool_calls:1/);
});

ctest("cli layout: the top-level turn_timeout_sec bounds the single turn (r7)", async () => {
  withheld(await goCli({}, { turn_timeout_sec: 1 }), /total_timeout_before:group:correctness\+tests/);
  assert.equal((await goCli({}, par({ turn_timeout_sec: 1 }))).status, "complete");
});

ctest("a native retry gets the whole turn budget while a legacy correction honors its shorter cap", async () => {
  const native = await goCli({ invalid: [0] }, { retry_timeout_sec: 1 });
  assert.equal(native.status, "complete", native.incompleteReasons.join());
  assert.equal(native.attempts.length, 2);
  withheld(await go({ invalid: [0] }, par({ retry_timeout_sec: 1 })), /total_timeout_before_retry/);
});

ctest("cli layout: selective cleanup is skipped when the database has no session id (X26/A77)", async () => {
  const ev = await goCli({ noTrajSid: true });
  withheld(ev, /model_unconfirmed/);
  assert.equal(ev.extra.sessionCleanup.skipped, "session database has no session id");
  assert.deepEqual(ev.extra.sessionCleanup.removed, []);
  assert.equal(fs.existsSync(ev.isolation.geminiHome), false);
  for (const item of ev.extra.sessionCleanups) assert.equal(fs.existsSync(path.join(profileAcp, "conversations", item.sessionId + ".db")), false);
});

ctest("cli layout: non-read tools, reads outside the snapshot, log-file errors, auth and session mode are fatal", async () => {
  withheld(await goCli({ toolName: { 0: "run_command" } }), /non_view_file_tool_calls:1/);
  withheld(await goCli({ readPath: { 0: "/etc/hosts" } }), /tool_read_outside_snapshot/);
  withheld(await goCli({ stderrLine: { 0: "E1126 agent.go:1] RESOURCE_EXHAUSTED quota" } }), /agent_error:group:correctness/);
  withheld(await goCli({ mode: "auto" }), /session_mode_not_default:auto/);
  const b = await goCli({ browser: true });
  withheld(b, /auth_required/);
  assert.equal(b.extra.authRequired, true);
});

ctest("cli layout: selective cleanup is skipped when the database workspace is not this run's snapshot", async () => {
  const ev = await goCli({ workspace: "/somewhere/else" });
  withheld(ev, /model_unconfirmed/);
  assert.equal(ev.extra.sessionCleanup.skipped, "session database workspace differs from runner cwd");
  assert.ok(ev.warnings.includes(`selective session cleanup skipped: ${ev.extra.sessionCleanup.skipped}`));
  assert.ok(!ev.warnings.some(w => w.includes("session files not removed")));
  assert.ok(ev.hostLimits.some(limit => limit.includes("disposable profile")));
  assert.deepEqual(ev.extra.sessionCleanup.removed, []);
  assert.equal(fs.existsSync(ev.isolation.geminiHome), false);
  for (const item of ev.extra.sessionCleanups) assert.equal(fs.existsSync(path.join(profileAcp, "conversations", item.sessionId + ".db")), false);
});

// ---------------------------------------------------------------- r8 full-PR review fixes
ctest("cli: a non-JSON stdout line makes the run incomplete (X35)", async () => {
  withheld(await goCli({ garbage: { 0: true } }), /acp_stdout_unparseable:1/);
  withheld(await goCli({ nonRpc: { 0: true } }), /acp_stdout_unparseable:1/);
  // A87: an unterminated last line is parsed when stdout closes, both garbage and a late non-read tool call.
  withheld(await goCli({ trailingStdout: "garbled" }), /acp_stdout_unparseable:1/);
  const late = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "__SID__", update: { sessionUpdate: "tool_call", toolCallId: "late", name: "run_command", title: "Run", args: { command: "ls" } } } });
  withheld(await goCli({ trailingStdout: late }), /non_view_file_tool_calls:1/);
});

ctest("cli: JSON-RPC objects with an empty or non-string method, or a response without result/error, are unparseable (A1/A3)", async () => {
  for (const line of ['{"jsonrpc":"2.0","method":""}', '{"jsonrpc":"2.0","id":1,"method":null}', '{"jsonrpc":"2.0","id":1,"method":""}', '{"jsonrpc":"2.0","method":7}', '{"jsonrpc":"2.0","id":"x"}']) {
    withheld(await goCli({ rawStdout: { 0: line } }), /acp_stdout_unparseable:1/);
  }
  // A response to an id the runner never sent stays a well-formed message (dropped, not counted).
  const stray = await goCli({ rawStdout: { 0: '{"jsonrpc":"2.0","id":999,"result":{}}' } });
  assert.equal(stray.status, "complete", stray.incompleteReasons.join());
});

ctest("cli: a descendant outside the group that keeps the pipes open makes the run incomplete (X36)", async () => {
  const ev = await goCli({ escapeStdio: true });
  withheld(ev, /pipes_abandoned/);
  assert.equal(ev.extra.process.pipesClosed, false);
  const ok = await goCli();
  assert.equal(ok.status, "complete", ok.incompleteReasons.join());
  assert.equal(ok.extra.process.pipesClosed, true);
});

ctest("cli: matchesPinned is false when the per-generation model check fails (A84)", async () => {
  const ev = await goCli({ genModel: "gemini-3.8-flash" });
  withheld(ev, /generation_model_mismatch/);
  assert.equal(ev.matchesPinned, false);
  assert.equal((await goCli()).matchesPinned, true);
});

test("antigravity env: minimal allowlist plus env_passthrough; the credential denylist still wins (X34/A83)", () => {
  const base = { PATH: "/bin", HOME: "/h", LC_ALL: "C", GITHUB_TOKEN: "s", ANTHROPIC_API_KEY: "sk", HTTPS_PROXY: "http://p", NODE_OPTIONS: "--require x", CLOUDSDK_AUTH_ACCESS_TOKEN: "t", KEEP_ME: "1", GEMINI_API_KEY: "k" };
  const env = buildEnv(base, { geminiHome: "/iso", tmpDir: "/t", harness: "/h", layout: "cli", passthrough: ["KEEP_ME", "GEMINI_API_KEY"] });
  for (const k of ["GITHUB_TOKEN", "ANTHROPIC_API_KEY", "HTTPS_PROXY", "NODE_OPTIONS", "CLOUDSDK_AUTH_ACCESS_TOKEN", "GEMINI_API_KEY"]) assert.equal(env[k], undefined, k);
  assert.equal(env.KEEP_ME, "1");
  assert.equal(env.PATH, "/bin");
  assert.equal(env.LC_ALL, "C");
  assert.equal(env.GEMINI_HOME, "/iso");
});

// ---------------------------------------------------------------- r8: prompt budget keeps the prior blocks whole
const priorFiles = (claimBytes = 10) => {
  const prior = path.join(tmp, `budget-prior-${claimBytes}.json`), disp = path.join(tmp, `budget-disp-${claimBytes}.json`);
  fs.writeFileSync(prior, JSON.stringify([{ id: "X1", sev: "med", loc: "src/a.ts:1", claim: "c".repeat(claimBytes), evidence: "e", check: "k" }, { id: "C2", sev: "low", loc: "src/a.ts:2", claim: "c", evidence: "e", check: "k" }]));
  fs.writeFileSync(disp, JSON.stringify([{ id: "X1", disposition: "fixed", ref: "abc" }, { id: "C2", disposition: "accepted", ref: "why" }]));
  return { prior, dispositions: disp };
};
const bigChecklist = () => {
  const f = path.join(tmp, "big-checklist.md");
  fs.writeFileSync(f, `# Big checklist\n${"- check every branch of the change and its tests ✓\n".repeat(4000)}`);
  return f;
};

ctest("r8: a large checklist is truncated, never the earlier findings or dispositions; the runtime's 134,525-byte cut is avoided", async () => {
  const fake = { cutTextAt: 134_525, priorAware: true };
  const ev = await goCli(fake, {}, { ...priorFiles(), checklist: [bigChecklist()] });
  assert.equal(ev.status, "complete", ev.incompleteReasons.join());
  assert.deepEqual(ev.review.prior_verification.map((p) => [p.id, p.verified]), [["X1", true], ["C2", true]]);
  const b = ev.prompt.budget;
  assert.equal(b.maxBytes, 120_000);
  assert.equal(b.turns.length, 1);
  assert.ok(b.turns[0].bytes <= 120_000, `first text block ${b.turns[0].bytes} bytes`);
  assert.equal(b.turns[0].checklist.truncated, true);
  assert.ok(b.turns[0].checklist.shownBytes > 0 && b.turns[0].checklist.shownBytes < b.turns[0].checklist.totalBytes);
  assert.ok(ev.warnings.some((w) => /^checklist truncated in .* to fit max_prompt_text_bytes 120000/.test(w)), ev.warnings.join("\n"));
  // Without a budget the block passes the runtime cut, which drops the turn rule at its end: incomplete.
  withheld(await goCli(fake, { max_prompt_text_bytes: null }, { ...priorFiles(), checklist: [bigChecklist()] }), /schema_invalid_after_retry/);
});

ctest("r8: earlier findings + dispositions that alone exceed the budget make the run incomplete before the server starts", async () => {
  const ev = await goCli({ priorAware: true }, { max_prompt_text_bytes: 8192 }, { ...priorFiles(20_000), checklist: [bigChecklist()] });
  withheld(ev, /^prompt_over_budget: the parts that are never cut need \d+ bytes \(.*earlier_findings \d+.*\) of max_prompt_text_bytes 8192/m);
  assert.deepEqual(ev.attempts, []);
  assert.equal(ev.argv, null);
  // A4: no host ran, so the budget reason is the only one.
  assert.deepEqual(ev.incompleteReasons.filter((r) => !r.startsWith("prompt_over_budget")), []);
  assert.equal(ev.matchesPinned, false);
  assert.match(ev.effortCheck, /^not run/);
  assert.ok(ev.prompt.budget.overBudget.sizes.earlier_findings > 20_000);
});

test("r8/X3: the pre-check reserve covers every turn rule and id start the loop can build", () => {
  const input = { snapshot: "/s", scope: ["src/a.ts"], files: [{ path: "src/a.ts", kind: "scope", lines: 1 }], dimensions: DIMS, briefText: "b", diffText: "d", checklist: [], prior: [], dispositions: [] };
  const bytes = (s) => Buffer.byteLength(s);
  for (const priorIds of [[], ["A999"], ["X1", "C22", "A999"]]) for (const idStart of [1, 9, 1000]) for (const turn of [{ dims: ["security"], files: null }, { dims: ["correctness", "tests"], files: ["src/a.ts", "src/b.ts"] }]) {
    const prefix = "A";
    const core = (start) => buildPrompt({ ...input, prior: priorIds.map((id) => ({ id })), dispositions: priorIds.map((id) => ({ id })) }, { prefix, idStart: start, dimensions: turn.dims, priorIds, includeDiff: false });
    const budget = bytes(core(idStart)) + preflightReserve(turn, { prefix, idStart, priorIds });
    // Codex X3: a sole prior already verified ("none left") and a later id start with more digits.
    for (const start of [idStart, idStart + 9, idStart * 10 + 99, idStart + 999]) for (const last of [false, true]) for (const mustCover of [priorIds, []]) {
      const actual = bytes(core(start)) + bytes(`\n\n${turnRule(turn, { prefix, turnStart: start, last, mustCover, priorIds })}`);
      assert.ok(actual <= budget, `${JSON.stringify({ priorIds, idStart, start, last, mustCover })}: ${actual} > ${budget}`);
    }
  }
});
