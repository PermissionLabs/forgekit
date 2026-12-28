// Which login ("account") a reviewer host runs on when T3 has several instances of one provider.
//
// `provider_usage_limits` names an instance only as `<provider>:<n>`; it never says where that login lives. The
// place comes from the T3 settings on this machine (instance id, driver, display name, enabled flag, home path and
// the names of environment overrides; no login file, token or other value is read) or from `plan --account-home`.
// Anything that cannot be decided is returned as { problem }: callers stop, they never run on another account.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Per host: the variable that selects the login, T3's driver name and default label, and variables that would
 * authenticate the child some other way (so the selected login would not be the one used).
 */
export const ACCOUNT_HOSTS = {
  claude: { env: "CLAUDE_CONFIG_DIR", driver: "claudeAgent", label: "Claude", credentials: /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_(OAUTH_.*|API_KEY.*|USE_.*))$/ },
  codex: { env: "CODEX_HOME", driver: "codex", label: "Codex", credentials: /^(OPENAI_(API_KEY|BASE_URL)|CODEX_(API_KEY|ACCESS_TOKEN))$/ },
};

const expand = (p, home) => (p === "~" ? home : p.startsWith("~/") ? path.join(home, p.slice(2)) : p);
const isObject = (x) => !!x && typeof x === "object" && !Array.isArray(x);

/** { file } of the T3 settings on this machine: $T3CODE_HOME (set in every T3 session), else the only installation. */
export function t3SettingsFile(env = process.env, home = os.homedir()) {
  const at = (root) => path.join(root, "userdata", "settings.json");
  if (env.T3CODE_HOME?.trim()) {
    const file = at(path.resolve(expand(env.T3CODE_HOME.trim(), home)));
    return fs.existsSync(file) ? { file } : { problem: `no T3 settings at ${file} (T3CODE_HOME)` };
  }
  const found = [".t3", ".t3-custom"].map((d) => at(path.join(home, d))).filter((f) => fs.existsSync(f));
  if (found.length === 1) return { file: found[0] };
  return { problem: found.length ? `several T3 installations (${found.join(", ")}); set T3CODE_HOME to the one the usage data came from` : "no T3 settings file on this machine" };
}

/** Configured instances of one T3 driver, in settings order, reduced to the fields used here: { instances } or { problem }. */
export function t3Instances(host, { env = process.env, home = os.homedir() } = {}) {
  const spec = ACCOUNT_HOSTS[host];
  const where = t3SettingsFile(env, home);
  if (where.problem) return where;
  let settings;
  // The parse error text can quote the file, so it is never repeated.
  try { settings = JSON.parse(fs.readFileSync(where.file, "utf8")); } catch { return { problem: `cannot read ${where.file} as JSON` }; }
  const configured = isObject(settings?.providerInstances) ? settings.providerInstances : {};
  const list = Object.entries(configured).filter(([, v]) => isObject(v) && v.driver === spec.driver);
  // T3 adds the built-in default instance (id = driver name) when the settings do not list it.
  if (!Object.hasOwn(configured, spec.driver)) list.push([spec.driver, { driver: spec.driver }]);
  return {
    file: where.file,
    instances: list.map(([id, v]) => ({
      id,
      displayName: typeof v.displayName === "string" ? v.displayName : "",
      enabled: (v.enabled ?? v.config?.enabled ?? true) !== false,
      ...instanceHome(spec, id, v, home),
    })),
  };
}

/** Where one instance's login lives: { dir } (null: the variable stays unset) or { problem }. */
function instanceHome(spec, id, v, home) {
  const config = isObject(v.config) ? v.config : {};
  const overrides = (Array.isArray(v.environment) ? v.environment : []).filter((e) => typeof e?.name === "string" && e.unset === undefined);
  const other = overrides.find((e) => e.name === "HOME" || spec.credentials.test(e.name));
  if (other) return { problem: `instance ${id} sets ${other.name} in its own environment` };
  if (spec.driver === "codex" && ((typeof config.shadowHomePath === "string" && config.shadowHomePath.trim()) || (config.setupMode === "managed" && id !== spec.driver)))
    return { problem: `instance ${id} uses a T3-managed Codex home` };
  // Not real-pathed: Claude Code derives the macOS keychain entry from the exact CLAUDE_CONFIG_DIR string, so it must
  // be the string T3 passes. For the same reason an unset home stays unset: ~/.claude spelled out is another login.
  if (typeof config.homePath === "string" && config.homePath.trim()) return absolute(expand(config.homePath.trim(), home), id);
  const own = overrides.findLast((e) => e.name === spec.env);
  if (!own) return { dir: null };
  if (own.sensitive === true || typeof own.value !== "string" || !own.value.trim()) return { problem: `instance ${id} sets ${spec.env} to a value that cannot be read from the settings` };
  return absolute(expand(own.value.trim(), home), id);
}
const absolute = (p, id) => (path.isAbsolute(p) ? { dir: path.resolve(p) } : { problem: `instance ${id} has a home path that is not absolute` });

// T3 numbers the instances of a driver by display name, then id (not by settings order, although the tool calls it
// the "nth configured instance"). An instance without a display name sorts as "" or as the driver's own label.
const byName = (label) => (a, b) => (a.displayName || label).localeCompare(b.displayName || label) || a.id.localeCompare(b.id);

/**
 * Where the login of each usage entry lives. entries: every provider_usage_limits entry of this host's provider, as
 * [{ instance, disabled }] in payload order. explicit: { "<provider>:<n>": "<dir>" | "default" } from --account-home.
 * Returns { <instance>: { instance, instanceId?, home, source } | { instance, problem } }; home null = variable unset.
 * The numbering is an app detail, so a mapping is used only when the settings match the usage data (same count, same
 * disabled positions) and every ordering that matches them puts the same instance at that position.
 */
export function resolveAccounts(host, entries, { explicit = {}, env = process.env, home = os.homedir() } = {}) {
  const out = {};
  const spec = ACCOUNT_HOSTS[host];
  const put = (instance, v) => { out[instance] = { instance, ...v }; };
  const t3 = !spec ? { problem: `${host} has no per-account selection; its login is chosen by hosts.${host}.runtime in the policy` } : t3Instances(host, { env, home });
  let orders = [];
  let mismatch = t3.problem ?? null;
  if (!mismatch) {
    const list = t3.instances;
    orders = [[...list].sort(byName("")), [...list].sort(byName(spec.label)), list]
      .filter((o) => o.length === entries.length && o.every((x, i) => x.enabled === !entries[i].disabled));
    if (!orders.length) mismatch = `the T3 settings (${list.length} ${spec.driver} instance(s), ${list.filter((x) => x.enabled).length} enabled) do not match the usage data (${entries.length}, ${entries.filter((e) => !e.disabled).length} enabled); was it saved on another machine?`;
  }
  const callerDir = spec && env[spec.env]?.trim() ? path.resolve(env[spec.env].trim()) : null;
  entries.forEach((e, i) => {
    if (Object.hasOwn(explicit, e.instance)) {
      if (!spec) return put(e.instance, { problem: t3.problem });
      return put(e.instance, { home: explicit[e.instance] === "default" ? null : path.resolve(expand(explicit[e.instance], home)), source: "--account-home" });
    }
    if (mismatch) return put(e.instance, { problem: mismatch });
    const at = orders.map((o) => o[i]);
    if (at.some((x) => x.id !== at[0].id)) return put(e.instance, { problem: `cannot tell which T3 instance is ${e.instance} (${[...new Set(at.map((x) => x.id))].join(" or ")})` });
    const inst = at[0];
    if (inst.problem) return put(e.instance, { instanceId: inst.id, problem: inst.problem });
    // An instance without a home inherits T3's own environment. A caller home that belongs to no instance may be just that.
    if (inst.dir === null && callerDir && !t3.instances.some((x) => x.dir === callerDir))
      return put(e.instance, { instanceId: inst.id, problem: `instance ${inst.id} has no home path and ${spec.env} is set here to a directory of no T3 instance, so its login may be there or at the default` });
    put(e.instance, { instanceId: inst.id, home: inst.dir, source: "t3-settings" });
  });
  return out;
}

/** Parse --account-home values ("claudeAgent:1=default", "claudeAgent:3=/dir"). */
export function parseAccountHomes(values) {
  const out = {};
  for (const v of values) {
    const m = /^([A-Za-z]+:[1-9]\d*)=(.+)$/.exec(v);
    if (!m || !(m[2] === "default" || m[2].startsWith("/") || m[2].startsWith("~/"))) throw new Error(`--account-home ${v}: expected <provider>:<n>=<absolute dir>|default`);
    if (Object.hasOwn(out, m[1])) throw new Error(`--account-home ${m[1]} given twice`);
    out[m[1]] = m[2];
  }
  return out;
}

/**
 * The account a run must use, taken from a saved plan: the one the plan chose, or `want` (<provider>:<n>) when a human
 * picked another. Throws with the reason when the plan has none or its location is unknown or gone.
 */
export function accountFromPlan(plan, host, want = null) {
  const h = isObject(plan?.hosts) ? plan.hosts[host] : null;
  if (!isObject(h)) throw new Error(`--plan has no entry for ${host}`);
  if (h.decision === "excluded") throw new Error(`--plan: ${host} is the author, never a reviewer`);
  const all = Array.isArray(h.accounts) ? h.accounts : [];
  const names = all.filter((a) => a.decision !== "disabled").map((a) => a.instance).join(", ");
  let account = h.account;
  if (want) {
    const a = all.find((x) => x.instance === want);
    if (!a) throw new Error(`--account ${want}: not in the plan (${names || "no accounts"})`);
    if (a.decision === "disabled") throw new Error(`--account ${want}: this account is disabled in T3`);
    account = a.account;
  }
  if (!isObject(account)) throw new Error(`--plan chose no ${host} account (${h.reason}); ${names ? `pass --account with one of ${names}` : "run plan with --usage"}`);
  if (account.source === "caller") return account;
  if (account.problem || !(account.home === null || (typeof account.home === "string" && path.isAbsolute(account.home))))
    throw new Error(`location of ${host} account ${account.instance} is unknown: ${account.problem ?? "no home in the plan"}; run plan again with --account-home ${account.instance}=<dir>|default`);
  if (account.home !== null && !fs.statSync(account.home, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`home of ${host} account ${account.instance} does not exist: ${account.home}`);
  return account;
}

/**
 * The account of a run without --plan: the caller's own login, as before. Names the matching T3 instance when there is
 * exactly one and warns when several accounts are enabled, because nothing chose between them.
 */
export function callerAccount(host, { env = process.env, home = os.homedir() } = {}) {
  const spec = ACCOUNT_HOSTS[host];
  if (!spec) return { source: "caller" };
  const dir = env[spec.env]?.trim() ? path.resolve(env[spec.env].trim()) : null;
  const t3 = t3Instances(host, { env, home });
  const here = (t3.instances ?? []).filter((x) => !x.problem && x.dir === dir);
  const same = here.some((x) => x.enabled) ? here.filter((x) => x.enabled) : here;
  const enabled = (t3.instances ?? []).filter((x) => x.enabled).length;
  const instanceId = same.length === 1 ? same[0].id : undefined;
  return {
    source: "caller", home: dir, ...(instanceId ? { instanceId } : {}),
    ...(enabled > 1 ? { warning: `${enabled} ${host} accounts are enabled in T3; this run used the caller's own (${instanceId ?? "no matching instance"}). Pass --plan to run on the account the plan chose` } : {}),
  };
}

/** Apply a pinned account to a child environment (in place). Nothing changes for the caller's own account. */
export function applyAccount(env, host, account) {
  const spec = ACCOUNT_HOSTS[host];
  if (!spec || !account || account.source === "caller") return env;
  const other = Object.keys(env).find((k) => spec.credentials.test(k));
  if (other) throw new Error(`${other} (env_passthrough) would replace the login of account ${account.instance}`);
  if (account.home === null) delete env[spec.env];
  else env[spec.env] = account.home;
  return env;
}
