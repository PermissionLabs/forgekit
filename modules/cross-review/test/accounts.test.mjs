// Several accounts of one provider: choosing one by usage, finding its login, running on it. No model calls, no real
// T3 settings or logins: every home directory here is a temporary one.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { accountFromPlan, callerAccount, parseAccountHomes, resolveAccounts, t3SettingsFile } from "../lib/accounts.mjs";
import { hostPace, planForInstallation } from "../lib/plan.mjs";
import { defaultPolicyPath, loadPolicy, policyProblems } from "../lib/policy.mjs";
import * as claude from "../adapters/claude.mjs";
import * as codex from "../adapters/codex.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { policy } = loadPolicy(defaultPolicyPath());
let tmp;
before(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cross-review-accounts-"))); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const OBS = "2026-12-28T04:43:00.000Z";
const at = (hours) => new Date(Date.parse(OBS) + hours * 3600_000).toISOString();
const weekly = (left, hours, id = "claude:seven_day") => ({ id, kind: "weekly", remainingFraction: left, resetsAt: at(hours), windowDurationSec: 604800, pace: { computable: true } });
const ok = (n, left, hours) => ({ provider: "claudeAgent", instance: `claudeAgent:${n}`, status: "ok", observedAt: OBS, windows: [weekly(left, hours)] });
const off = (n) => ({ provider: "claudeAgent", instance: `claudeAgent:${n}`, status: "unavailable", unavailableReason: "disabled", windows: [] });
const unread = (n, why = "stale") => ({ provider: "claudeAgent", instance: `claudeAgent:${n}`, status: "unavailable", unavailableReason: why, windows: [] });
const usage = (...providers) => ({ providers });
const home = () => fs.mkdtempSync(path.join(tmp, "home-"));

/** A home with a T3 settings file; returns { home, env }. */
function machine(instances, { dir = ".t3" } = {}) {
  const h = home();
  fs.mkdirSync(path.join(h, dir, "userdata"), { recursive: true });
  fs.writeFileSync(path.join(h, dir, "userdata", "settings.json"), JSON.stringify({ providerInstances: instances }));
  return { home: h, env: { HOME: h }, isDir: () => true }; // the homes named in these settings need not exist
}
const THREE = {
  codex: { driver: "codex" },
  claudeAgent: { driver: "claudeAgent" },
  second: { driver: "claudeAgent", displayName: "Claude - b", enabled: false },
  third: { driver: "claudeAgent", displayName: "Claude - c", enabled: true, config: { homePath: "~/.claude-third" } },
};
const entries = (...flags) => flags.map((disabled, i) => ({ instance: `claudeAgent:${i + 1}`, disabled }));
const known = (host, list) => Object.fromEntries(list.map((e) => [e.instance, { instance: e.instance, home: null, source: "t3-settings" }]));
const pace = (u, grade = "high", accountsOf = known) => hostPace(policy, "claude", u, grade, { accountsOf });

test("the reported case: 96% left until today and 1% left for days -> the first account, with the reason and the others", () => {
  const r = pace(usage(ok(1, 0.96, 4.3), off(2), ok(3, 0.01, 93)));
  assert.equal(r.decision, "use");
  assert.equal(r.account.instance, "claudeAgent:1");
  assert.match(r.reason, /^pace [\d.]+ >= 1 \(claudeAgent:1, most room: 96% left\); others: claudeAgent:2 disabled; claudeAgent:3 skip \(pace 0\.02 < 0\.6\)$/);
  assert.deepEqual(r.accounts.map((a) => [a.instance, a.decision]), [["claudeAgent:1", "use"], ["claudeAgent:2", "disabled"], ["claudeAgent:3", "skip"]]);
});

test("disabled accounts never count: one enabled account gets the same verdict as when it is the only entry", () => {
  for (const [left, hours] of [[0.9, 84], [0.4, 84], [0.1, 84], [0.5, 0.5]]) for (const grade of ["standard", "high"]) {
    const { accounts: _a, account: _b, ...alone } = pace(usage(ok(1, left, hours)), grade);
    const { accounts, account, ...among } = pace(usage(off(1), ok(2, left, hours), off(3)), grade);
    assert.deepEqual(among, alone);
    assert.equal(account.instance, "claudeAgent:2");
    assert.equal(accounts.length, 3);
  }
  assert.deepEqual(pace(usage(off(1), unread(2))).reason, pace(usage(unread(1))).reason);
  for (const u of [usage(off(1)), usage(off(1), off(2))]) assert.match(pace(u).decision + pace(u).reason, /^askusage unavailable: .*disabled/);
});

test("an account whose usage cannot be read does not stop the others; without a usable one the plan asks or skips", () => {
  const r = pace(usage(unread(1, "probeFailed"), ok(2, 0.9, 84)));
  assert.equal(r.decision, "use");
  assert.equal(r.account.instance, "claudeAgent:2");
  assert.match(r.reason, /claudeAgent:1 ask \(usage unavailable: probeFailed\)/);
  const none = pace(usage(unread(1), ok(2, 0.1, 84)));
  assert.equal(none.decision, "ask");
  assert.equal(none.account, undefined);
  assert.match(none.reason, /no usable account: claudeAgent:1 ask .*claudeAgent:2 skip/);
  // Every account over pace: a skip that names the best one, so "run anyway" has an account.
  const over = pace(usage(ok(1, 0.1, 84), ok(2, 0.2, 84), off(3)));
  assert.equal(over.decision, "skip");
  assert.equal(over.account.instance, "claudeAgent:2");
  assert.match(over.reason, /^pace 0\.40 < 0\.6 \(claudeAgent:2, most room: 20% left\); others: claudeAgent:1 skip .*claudeAgent:3 disabled$/);
});

test("most room: higher pace first, more left on a tie, quota about to reset first, almost empty accounts last", () => {
  const pick = (...e) => pace(usage(...e)).account.instance;
  assert.equal(pick(ok(1, 0.6, 84), ok(2, 0.9, 84)), "claudeAgent:2");
  assert.equal(pick(ok(1, 0.45, 84), ok(2, 0.9, 168)), "claudeAgent:2");
  assert.equal(pick(ok(1, 0.9, 84), ok(2, 0.5, 0.5)), "claudeAgent:2"); // resets in 30 min: unused quota is lost
  assert.equal(pick(ok(1, 0.02, 0.5), ok(2, 0.9, 150)), "claudeAgent:2"); // but 2% may run out during the review
  assert.equal(pick(ok(1, 0, 0.5), ok(2, 0.6, 168)), "claudeAgent:2");
  // The grade still applies per account.
  assert.equal(pace(usage(ok(1, 0.4, 84), ok(2, 0.45, 84)), "standard").decision, "skip");
  const bad = JSON.parse(JSON.stringify(policy));
  bad.pace.nearly_empty_below = 2;
  assert.match(policyProblems(bad).join(), /nearly_empty_below/);
});

test("the chosen account's location is unknown -> ask with the reason, never the other account", () => {
  const nowhere = (h, list) => Object.fromEntries(list.map((e) => [e.instance, { instance: e.instance, problem: "no T3 settings" }]));
  const r = pace(usage(ok(1, 0.9, 84), ok(2, 0.8, 84)), "high", nowhere);
  assert.equal(r.decision, "ask");
  assert.equal(r.account, undefined);
  assert.match(r.reason, /claudeAgent:1, most room.*location of claudeAgent:1 is unknown: no T3 settings \(plan --account-home claudeAgent:1=/);
});

test("T3 settings: disabled flags and homes map to <provider>:<n>; the default account keeps the variable unset", () => {
  const m = machine(THREE);
  const r = resolveAccounts("claude", entries(false, true, false), m);
  const { note, ...first } = r["claudeAgent:1"];
  assert.match(note, /taken as the default login/);
  assert.deepEqual(first, { instance: "claudeAgent:1", instanceId: "claudeAgent", home: null, source: "t3-settings" });
  assert.deepEqual(r["claudeAgent:3"], { instance: "claudeAgent:3", instanceId: "third", home: path.join(m.home, ".claude-third"), source: "t3-settings" });
  // The built-in default instance exists although the settings do not list it.
  const { claudeAgent, ...rest } = THREE;
  assert.equal(resolveAccounts("claude", entries(false, true, false), machine(rest))["claudeAgent:1"].instanceId, "claudeAgent");
  assert.equal(resolveAccounts("claude", entries(false), machine({}))["claudeAgent:1"].home, null);
  // Codex goes through the same code with CODEX_HOME.
  const c = machine({ codex: { driver: "codex" }, two: { driver: "codex", displayName: "Codex 2", config: { homePath: "/srv/codex2" } } });
  assert.equal(resolveAccounts("codex", [{ instance: "codex:1" }, { instance: "codex:2" }], c)["codex:2"].home, "/srv/codex2");
});

test("T3 numbering: display name (the driver label when unset), then id; never settings order", () => {
  const dir = (n) => ({ homePath: `/srv/${n}` });
  const ids = (instances) => Object.values(resolveAccounts("claude", entries(false, false, false), machine(instances))).map((a) => a.instanceId);
  const d = { driver: "claudeAgent" };
  assert.deepEqual(ids({ z: { ...d, displayName: "Claude - z", config: dir("z") }, m: { ...d, displayName: "Claude - m", config: dir("m") }, claudeAgent: d }), ["claudeAgent", "m", "z"]);
  assert.deepEqual(ids({ claudeAgent: d, a: { ...d, displayName: "Alpha", config: dir("a") }, b: { ...d, config: dir("b") } }), ["a", "b", "claudeAgent"]);
});

test("T3 environment lists: applied in order, a later unset undoes the value; an unproven default login is noted", () => {
  const set = { name: "CLAUDE_CONFIG_DIR", value: "/srv/x" };
  const one = (environment, env = {}) => { const m = machine({ claudeAgent: { driver: "claudeAgent", environment } }); return resolveAccounts("claude", entries(false), { ...m, env })["claudeAgent:1"]; };
  assert.equal(one([set]).home, "/srv/x");
  for (const u of [{ name: "CLAUDE_CONFIG_DIR", unset: "exact" }, { name: "CLAUDE_", unset: "prefix" }]) {
    assert.equal(one([set, u]).home, null);
    assert.equal(one([set, u]).note, undefined);
    assert.equal(one([u, set]).home, "/srv/x");
  }
  assert.match(one([]).note, /taken as the default login/);
  assert.match(one([], { T3CODE_THREAD_ID: "t" }).note, /taken as the default login/); // the caller may have had it unset (X3)
  // The value reaches the child exactly as T3 passes it: not trimmed, not normalized (X6).
  for (const value of ["/srv/account ", "/srv/link/../x", "/srv/x/"]) assert.equal(one([{ name: "CLAUDE_CONFIG_DIR", value }]).home, value);
  assert.match(one([{ name: "CLAUDE_CONFIG_DIR", value: "rel" }]).problem, /not absolute/);
});

test("T3 settings that do not clearly identify the account are a problem, never a guess", () => {
  const first = (instances, flags = [false, false], over = {}) => { const m = machine(instances); return resolveAccounts("claude", entries(...flags), { ...m, env: { ...m.env, ...over } })["claudeAgent:1"].problem; };
  const a = { driver: "claudeAgent" };
  const b = (o = {}) => ({ driver: "claudeAgent", displayName: "Claude - b", config: { homePath: "/srv/b" }, ...o });
  assert.equal(first({ claudeAgent: a, b: b() }), undefined);
  assert.match(first({ claudeAgent: a, b: b() }, [false, false, false]), /do not match the usage data/);
  assert.match(first({ claudeAgent: a, b: b() }, [false, true]), /do not match the usage data/);
  assert.match(first({ claudeAgent: { ...a, environment: [{ name: "ANTHROPIC_API_KEY", value: "secret-value" }] }, b: b() }), /^instance claudeAgent sets ANTHROPIC_API_KEY in its own environment$/);
  assert.match(first({ claudeAgent: { ...a, environment: [{ name: "CLAUDE_CONFIG_DIR", value: "secret-value", sensitive: true }] }, b: b() }), /cannot be read/);
  assert.equal(first({ claudeAgent: { ...a, environment: [{ name: "ANTHROPIC_API_KEY", unset: "exact", value: "" }] }, b: b() }), undefined);
  assert.match(first({ claudeAgent: a, b: b() }, [false]), /do not match the usage data/);
  assert.match(first({ claudeAgent: a, b: b() }, [false, false], { CLAUDE_CONFIG_DIR: "/elsewhere" }), /directory of no T3 instance/);
  assert.equal(first({ claudeAgent: a, b: b() }, [false, false], { CLAUDE_CONFIG_DIR: "/srv/b" }), undefined);
  const h = home();
  assert.match(resolveAccounts("claude", entries(false, false), { home: h, env: {} })["claudeAgent:1"].problem, /no T3 settings file/);
  // Unreadable settings: the file's content never reaches the message.
  const m = machine({});
  fs.writeFileSync(path.join(m.home, ".t3/userdata/settings.json"), "secret-value {");
  assert.doesNotMatch(resolveAccounts("claude", entries(false, false), m)["claudeAgent:1"].problem, /secret-value/);
});

test("T3 settings file: T3CODE_HOME wins; two installations without it are ambiguous", () => {
  const m = machine({}, { dir: ".t3-custom" });
  const custom = path.join(m.home, ".t3-custom/userdata/settings.json");
  assert.equal(t3SettingsFile({}, m.home).file, custom);
  fs.cpSync(path.join(m.home, ".t3-custom"), path.join(m.home, ".t3"), { recursive: true });
  assert.match(t3SettingsFile({}, m.home).problem, /set T3CODE_HOME/);
  assert.equal(t3SettingsFile({ T3CODE_HOME: "~/.t3-custom" }, m.home).file, custom);
  assert.match(t3SettingsFile({ T3CODE_HOME: "/nowhere" }, m.home).problem, /no T3 settings at/);
});

test("--account-home names the place explicitly and wins over the settings", () => {
  assert.deepEqual(parseAccountHomes(["claudeAgent:1=default", "claudeAgent:3=/srv/c"]), { "claudeAgent:1": "default", "claudeAgent:3": "/srv/c" });
  for (const bad of [["claudeAgent:1"], ["claudeAgent:1=rel/dir"], ["claudeAgent=/x"], ["claudeAgent:1=/a", "claudeAgent:1=/b"]]) assert.throws(() => parseAccountHomes(bad), /--account-home/);
  const r = resolveAccounts("claude", entries(false, false), { home: home(), env: {}, isDir: () => true, explicit: { "claudeAgent:1": "default", "claudeAgent:2": "/srv/c" } });
  assert.deepEqual([r["claudeAgent:1"].home, r["claudeAgent:2"].home], [null, "/srv/c"]);
});

test("child environment: a pinned account replaces or removes the caller's login; the caller's own is unchanged", () => {
  const base = { PATH: "/bin", HOME: "/h", CLAUDE_CONFIG_DIR: "/caller", CODEX_HOME: "/caller-codex", ANTHROPIC_API_KEY: "k" };
  assert.equal(claude.buildEnv(base).CLAUDE_CONFIG_DIR, "/caller");
  assert.equal(claude.buildEnv(base, [], { source: "caller" }).CLAUDE_CONFIG_DIR, "/caller");
  assert.equal(claude.buildEnv(base, [], { instance: "claudeAgent:3", home: "/c3" }).CLAUDE_CONFIG_DIR, "/c3");
  assert.ok(!("CLAUDE_CONFIG_DIR" in claude.buildEnv(base, [], { instance: "claudeAgent:1", home: null })));
  assert.throws(() => claude.buildEnv(base, ["ANTHROPIC_API_KEY"], { instance: "claudeAgent:1", home: null }), /ANTHROPIC_API_KEY .*would replace the login/);
  assert.equal(codex.buildEnv(base, [], { instance: "codex:2", home: "/x2" }).CODEX_HOME, "/x2");
});

test("accountFromPlan: the plan's choice or an explicit one; unknown, disabled or missing places are refused", () => {
  const dir = home();
  const acc = (n, v) => ({ instance: `claudeAgent:${n}`, ...v });
  const p = (over) => ({ hosts: { claude: { decision: "ask", reason: "why", accounts: [
    { instance: "claudeAgent:1", decision: "skip", account: acc(1, { home: dir }) }, { instance: "claudeAgent:2", decision: "disabled", account: acc(2, { home: null }) },
    { instance: "claudeAgent:3", decision: "ask", account: acc(3, { problem: "nope" }) }, { instance: "claudeAgent:4", decision: "ask", account: acc(4, { home: path.join(dir, "gone") }) }], ...over } } });
  assert.throws(() => accountFromPlan(p(), "claude"), /chose no claude account \(why\); pass --account with one of claudeAgent:1, claudeAgent:3/);
  assert.equal(accountFromPlan(p({ account: acc(1, { home: null }) }), "claude").home, null);
  assert.equal(accountFromPlan(p(), "claude", "claudeAgent:1").home, dir);
  assert.throws(() => accountFromPlan(p(), "claude", "claudeAgent:2"), /disabled in T3/);
  assert.throws(() => accountFromPlan(p(), "claude", "claudeAgent:3"), /location of claude account claudeAgent:3 is unknown: nope/);
  assert.throws(() => accountFromPlan(p(), "claude", "claudeAgent:4"), /does not exist/);
  assert.throws(() => accountFromPlan(p(), "claude", "claudeAgent:9"), /not in the plan/);
  assert.throws(() => accountFromPlan(p(), "codex"), /no entry for codex/);
  assert.throws(() => accountFromPlan({ hosts: { claude: { decision: "excluded" } } }, "claude"), /author/);
});

test("callerAccount: names the caller's instance and warns only when several accounts are enabled", () => {
  const m = machine(THREE);
  const c = callerAccount("claude", { home: m.home, env: { CLAUDE_CONFIG_DIR: path.join(m.home, ".claude-third") } });
  assert.equal(c.instanceId, "third");
  assert.match(c.warning, /^2 claude accounts are enabled/);
  assert.equal(callerAccount("claude", { home: m.home, env: {} }).instanceId, "claudeAgent");
  // Named and recorded only by the exact value the child gets (X7).
  for (const suffix of [" ", "/"]) {
    const other = callerAccount("claude", { home: m.home, env: { CLAUDE_CONFIG_DIR: path.join(m.home, ".claude-third") + suffix } });
    assert.equal(other.instanceId, undefined);
    assert.equal(other.home, path.join(m.home, ".claude-third") + suffix);
  }
  const one = machine({ claudeAgent: { driver: "claudeAgent" } });
  assert.equal(callerAccount("claude", { home: one.home, env: {} }).warning, undefined);
  assert.deepEqual(callerAccount("claude", { home: home(), env: {} }), { source: "caller", home: null });
});

test("planForInstallation: a lone account without T3 settings still plans and runs on the caller's login", () => {
  const p = planForInstallation({ policy, author: "codex", dimensions: ["tests"], paths: ["a.ts"], usage: usage(ok(1, 0.9, 84)) }, home(), {});
  assert.equal(p.hosts.claude.decision, "use");
  assert.equal(p.hosts.claude.account.source, "caller");
  assert.deepEqual(accountFromPlan(p, "claude"), p.hosts.claude.account);
  assert.deepEqual(accountFromPlan(p, "claude", "claudeAgent:1"), p.hosts.claude.account); // naming it explicitly is the same (A2)
  // But one usage entry against settings with two instances is a contradiction, not a reason to use the caller's login (X1).
  const m = machine({ claudeAgent: { driver: "claudeAgent" }, b: { driver: "claudeAgent", config: { homePath: "/srv/b" } } });
  const q = planForInstallation({ policy, author: "codex", dimensions: ["tests"], paths: ["a.ts"], usage: usage(ok(1, 0.9, 84)) }, m.home, { CLAUDE_CONFIG_DIR: "/srv/b" });
  assert.equal(q.hosts.claude.decision, "use");
  assert.match(q.warnings.join(), /do not match the usage data/);
  assert.throws(() => accountFromPlan(q, "claude"), /location of claude account claudeAgent:1 is unknown/);
});

test("Antigravity: one enabled account beside disabled ones runs on its T3 profile with a warning (A1)", () => {
  const ag = (n, over = {}) => ({ provider: "antigravity", instance: `antigravity:${n}`, status: "ok", observedAt: OBS, windows: [
    { ...weekly(0.9, 2.5, "antigravity:gemini_5h"), kind: "session", windowDurationSec: 18000 }, weekly(0.9, 84, "antigravity:gemini_weekly")], ...over });
  const planOf = (...e) => planForInstallation({ policy, author: "codex", dimensions: ["tests"], paths: ["a.ts"], usage: usage(...e) }, home(), {});
  const p = planOf(ag(1), ag(2, { status: "unavailable", unavailableReason: "disabled", windows: [] }));
  assert.equal(p.hosts.antigravity.decision, "use");
  assert.doesNotMatch(p.warnings.join(), /account-home/);
  for (const want of [null, "antigravity:1"]) {
    const a = accountFromPlan(p, "antigravity", want);
    assert.equal(a.source, "caller");
    assert.match(a.warning, /only enabled antigravity account/);
  }
  assert.equal(accountFromPlan(planOf(ag(1)), "antigravity").warning, undefined);
  const two = planOf(ag(1), ag(2));
  assert.equal(two.hosts.antigravity.decision, "ask");
  assert.doesNotMatch(two.hosts.antigravity.reason, /account-home/);
  for (const want of [null, "antigravity:1"]) assert.throws(() => accountFromPlan(two, "antigravity", want), (e) => /hosts\.antigravity\.runtime\.profile/.test(e.message) && !/--account/.test(e.message)); // A5
});

test("--account-home for an account that is not in the usage data is refused; a missing home is an ask (A3, A4)", () => {
  const m = machine({ claudeAgent: { driver: "claudeAgent" }, b: { driver: "claudeAgent", displayName: "Claude - b", config: { homePath: "~/gone" } } });
  const planOf = (homes, ...e) => planForInstallation({ accountHomes: parseAccountHomes(homes), policy, author: "codex", dimensions: ["tests"], paths: ["a.ts"], usage: e.length ? usage(...e) : null }, m.home, {});
  for (const bad of ["claude:1=/srv/x", "claudeAgent:3=/srv/x"]) assert.throws(() => planOf([bad], ok(1, 0.9, 84), ok(2, 0.8, 84)), /no such account in --usage \(claudeAgent:1, claudeAgent:2\)/);
  assert.throws(() => planOf(["antigravity:1=default"], ok(1, 0.9, 84)), /hosts\.antigravity\.runtime/);
  assert.throws(() => planOf(["claudeAgent:1=default"]), /no such account/);
  const gone = planOf([], ok(1, 0.7, 84), ok(2, 0.9, 84)).hosts.claude;
  assert.equal(gone.decision, "ask");
  assert.match(gone.reason, /location of claudeAgent:2 is unknown: its home does not exist/);
  assert.equal(planOf([`claudeAgent:2=${m.home}`], ok(1, 0.7, 84), ok(2, 0.9, 84)).hosts.claude.account.home, m.home);
});

test("T3 settings changed after the usage was saved: a rename may have reordered the accounts, so the plan asks (X9)", () => {
  const d = { driver: "claudeAgent" };
  const m = machine({ a: { ...d, displayName: "Zzz" }, z: { ...d, displayName: "Zulu", config: { homePath: "~/z" } }, claudeAgent: { ...d, displayName: "Zzzz", enabled: false } });
  fs.mkdirSync(path.join(m.home, "z"));
  const changed = fs.statSync(path.join(m.home, ".t3", "userdata", "settings.json")).mtimeMs;
  const planOf = (usageSavedAt, homes = [], u = usage(ok(1, 0.9, 84), ok(2, 0.1, 84), off(3))) =>
    planForInstallation({ accountHomes: parseAccountHomes(homes), usageSavedAt, policy, author: "codex", dimensions: ["tests"], paths: ["a.ts"], usage: u }, m.home, {}).hosts.claude;
  const stale = planOf(changed - 1000);
  assert.equal(stale.decision, "ask");
  assert.match(stale.reason, /settings changed after the usage data was saved/);
  assert.equal(planOf(changed + 1000).account.instanceId, "z");
  assert.equal(planOf(null).account.instanceId, "z");
  assert.equal(planOf(changed - 1000, [`claudeAgent:1=${m.home}`]).account.home, m.home);
  // The CLI takes the time from the usage file.
  const f = (name, text) => { const p = path.join(m.home, name); fs.writeFileSync(p, text); return p; };
  const file = f("usage.json", JSON.stringify(usage(ok(1, 0.9, 84), ok(2, 0.1, 84), off(3))));
  const env = { ...process.env, HOME: m.home };
  delete env.T3CODE_HOME; delete env.CLAUDE_CONFIG_DIR;
  const cli = (sec) => {
    fs.utimesSync(file, sec, sec);
    const r = spawnSync(process.execPath, [path.join(HERE, "..", "cross-review.mjs"), "plan", "--author", "codex", "--paths-from", f("paths.txt", "a.ts\n"), "--dimensions", "tests", "--usage", file, "--out", path.join(m.home, "p.json"), "--policy", defaultPolicyPath()], { cwd: m.home, encoding: "utf8", env });
    assert.ok([0, 3].includes(r.status), r.stdout + r.stderr);
    return JSON.parse(fs.readFileSync(path.join(m.home, "p.json"), "utf8")).hosts.claude.decision;
  };
  assert.equal(cli(changed / 1000 - 5), "ask");
  assert.equal(cli(changed / 1000 + 5), "use");
});

test("usage saved again while plan reads it: the old content never gets the new time", () => {
  const d = { driver: "claudeAgent" };
  const m = machine({ claudeAgent: d, b: { ...d, displayName: "Claude - b", config: { homePath: "~/b" } } });
  fs.mkdirSync(path.join(m.home, "b"));
  const changed = fs.statSync(path.join(m.home, ".t3", "userdata", "settings.json")).mtimeMs / 1000;
  const before = JSON.stringify(usage(ok(1, 0.9, 84), ok(2, 0.1, 84)));
  const after = JSON.stringify(usage(ok(1, 0.1, 84), ok(2, 0.9, 84)));
  const file = path.join(m.home, "usage.json"), done = path.join(m.home, "done"), out = path.join(m.home, "p.json");
  fs.writeFileSync(path.join(m.home, "paths.txt"), "a.ts\n");
  const env = { ...process.env, HOME: m.home, SAVE_FILE: file, SAVE_TEXT: after, SAVE_SEC: String(changed + 5), SAVE_DONE: done };
  delete env.T3CODE_HOME; delete env.CLAUDE_CONFIG_DIR;
  // Saved before the T3 settings changed, then saved again (after that change) just before or after the content is read.
  for (const SAVE_WHEN of ["after", "before"]) for (const SAVE_HOW of ["write", "rename"]) {
    const label = `${SAVE_HOW} ${SAVE_WHEN} the read`;
    for (const f of [done, out]) fs.rmSync(f, { force: true });
    fs.writeFileSync(file, before);
    fs.utimesSync(file, changed - 5, changed - 5);
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(path.join(HERE, "fixtures", "save-during-read.mjs")).href, path.join(HERE, "..", "cross-review.mjs"), "plan", "--author", "codex", "--paths-from", "paths.txt", "--dimensions", "tests", "--usage", file, "--out", out, "--policy", defaultPolicyPath()],
      { cwd: m.home, encoding: "utf8", env: { ...env, SAVE_WHEN, SAVE_HOW } });
    assert.ok([0, 3].includes(r.status), `${label}: ${r.stdout}${r.stderr}`);
    assert.ok(fs.existsSync(done), `${label}: the file was not saved again`);
    assert.equal(fs.readFileSync(file, "utf8"), after, label);
    const { decision, reason, accounts } = JSON.parse(fs.readFileSync(out, "utf8")).hosts.claude;
    assert.equal(decision, "ask", label);
    assert.match(reason, /settings changed after the usage data was saved/, label);
    // Only a write into the same file before the read shows the new content (with the old time: an extra question at
    // most). After a rename, time and content both belong to the file that was opened.
    const readNew = SAVE_HOW === "write" && SAVE_WHEN === "before";
    assert.deepEqual(accounts.map((a) => a.decision), readNew ? ["skip", "use"] : ["use", "skip"], label);
  }
});

test("--account-home is used exactly as written: no trailing slash or link/.. is resolved away (X11)", () => {
  const m = machine({ claudeAgent: { driver: "claudeAgent" }, b: { driver: "claudeAgent", displayName: "Claude - b" } });
  // link -> real/deep, so link/../login is real/login on disk but login when resolved as text.
  for (const d of ["real/deep", "real/login", "login"]) fs.mkdirSync(path.join(m.home, d), { recursive: true });
  fs.symlinkSync("real/deep", path.join(m.home, "link"));
  for (const dir of [`${m.home}/login/`, `${m.home}/link/../login`]) {
    const p = planForInstallation({ accountHomes: parseAccountHomes([`claudeAgent:1=${dir}`]), policy, author: "codex", dimensions: ["tests"], paths: ["a.ts"], usage: usage(ok(1, 0.9, 84), ok(2, 0.1, 84)) }, m.home, {});
    const account = accountFromPlan(JSON.parse(JSON.stringify(p)), "claude");
    assert.equal(account.home, dir);
    assert.equal(claude.buildEnv({ PATH: "/bin", CLAUDE_CONFIG_DIR: "/srv/caller" }, [], account).CLAUDE_CONFIG_DIR, dir);
  }
});

test("a home that cannot be looked up concerns only its own account (X10)", () => {
  const d = { driver: "claudeAgent" };
  const m = machine({ claudeAgent: d, x: { ...d, displayName: "Claude - x", enabled: false, config: { homePath: "~/loop/in" } } });
  fs.symlinkSync("loop", path.join(m.home, "loop")); // ELOOP; an unreadable directory (EACCES) does not stop root
  const planOf = (...e) => planForInstallation({ policy, author: "codex", dimensions: ["tests"], paths: ["a.ts"], usage: usage(...e) }, m.home, {}).hosts.claude;
  const p = planOf(ok(1, 0.9, 84), off(2));
  assert.equal(p.decision, "use");
  assert.equal(p.account.instanceId, "claudeAgent");
  assert.match(p.accounts[1].account.problem, /does not exist or cannot be read/);
});

test("end to end: plan picks the account with room and run gives the child exactly that login (both accounts)", () => {
  const m = machine(THREE);
  const third = path.join(m.home, ".claude-third");
  fs.mkdirSync(third);
  const repo = path.join(m.home, "repo");
  const git = (...a) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", repo, ...a], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", repo]);
  fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\nexport const b = 2;\n");
  git("add", "-A"); git("commit", "-q", "-m", "init");
  const f = (name, text) => { const p = path.join(m.home, name); fs.writeFileSync(p, text); return p; };
  const seen = path.join(m.home, "seen.json");
  const p = JSON.parse(JSON.stringify(policy));
  p.host_order = ["claude", "codex", "antigravity"];
  p.hosts.claude.bin = path.join(HERE, "fixtures", "fake-claude.mjs");
  p.hosts.claude.env_passthrough = ["FAKE_CONFIG_DIR_OUT", "FAKE_REVIEW", "FAKE_READ"];
  const policyFile = f("policy.json", JSON.stringify(p));
  const diff = f("pr.patch", "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n export const a = 1;\n+export const b = 2;\n");
  const brief = f("brief.md", "Review.\n");
  // A private TMPDIR: other test files check that no snapshot is left in the shared one while this one runs.
  const env = { ...process.env, HOME: m.home, TMPDIR: fs.mkdtempSync(path.join(m.home, "tmp-")), FAKE_CONFIG_DIR_OUT: seen, FAKE_READ: "a.ts",
    FAKE_REVIEW: JSON.stringify({ verdict: "pass", coverage: { tests: "checked" }, findings: [], limits: [] }) };
  delete env.T3CODE_HOME; delete env.CODEX_HOME;
  const cli = (caller, ...args) => spawnSync(process.execPath, [path.join(HERE, "..", "cross-review.mjs"), ...args, "--policy", policyFile, "--dimensions", "tests"],
    { cwd: m.home, encoding: "utf8", env: { ...env, CLAUDE_CONFIG_DIR: caller } });
  const planWith = (name, u) => {
    const file = path.join(m.home, "plans", "new", name); // a missing parent directory is created
    const r = cli(third, "plan", "--author", "codex", "--paths-from", diff, "--usage", f(`usage-${name}`, JSON.stringify(u)), "--out", file);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return file;
  };
  const run = (caller, out, ...more) => {
    fs.rmSync(seen, { force: true });
    const r = cli(caller, "run", "--host", "claude", "--repo", repo, "--rev", "HEAD", "--diff", diff, "--scope", "a.ts", "--brief", brief, "--out", path.join(m.home, out), ...more);
    const file = path.join(m.home, out, "evidence.json");
    return { ...r, evidence: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null, child: fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen, "utf8")).CLAUDE_CONFIG_DIR : undefined };
  };
  // Called from the third account's session, the first one has room: the child must not inherit the caller's login.
  const toFirst = planWith("p1.json", usage(ok(1, 0.96, 4.3), off(2), ok(3, 0.01, 93)));
  const a = run(third, "r1", "--plan", toFirst);
  assert.equal(a.status, 0, a.stdout + a.stderr);
  assert.equal(a.child, null);
  assert.equal(a.evidence.account.instance, "claudeAgent:1");
  assert.equal(a.evidence.account.instanceId, "claudeAgent");
  assert.deepEqual(a.evidence.account.childEnv, { CLAUDE_CONFIG_DIR: null });
  assert.match(a.evidence.warnings.join("\n"), /^account: claudeAgent has no home path/m);
  assert.match(a.stdout, /account=claudeAgent:1 \(claudeAgent\) chosen by plan/);
  // The other way round.
  const b = run("", "r2", "--plan", planWith("p3.json", usage(ok(1, 0.01, 93), off(2), ok(3, 0.9, 84))));
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.equal(b.child, third);
  assert.equal(b.evidence.account.instance, "claudeAgent:3");
  // A human may pick another account from the plan; a place that is gone stops the run before any child starts.
  assert.equal(run("", "r3", "--plan", toFirst, "--account", "claudeAgent:3").child, third);
  fs.rmdirSync(third);
  const gone = run("", "r4", "--plan", toFirst, "--account", "claudeAgent:3");
  assert.equal(gone.status, 2);
  assert.match(gone.stderr, /does not exist/);
  assert.equal(gone.child, undefined);
  assert.match(run("", "r5", "--account", "claudeAgent:3").stderr, /--account needs --plan/);
  // Without --plan nothing changes, but the evidence says whose login it was.
  const plain = run(third, "r6");
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  assert.equal(plain.child, third);
  assert.equal(plain.evidence.account.source, "caller");
  assert.equal(plain.evidence.account.instanceId, "third");
  assert.match(plain.evidence.warnings.join("\n"), /2 claude accounts are enabled in T3/);
});
