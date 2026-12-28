// Claude Code reviewer adapter: `claude -p` with read-only built-in tools, no MCP, no settings, no session file.
// Flags verified against `claude --help` (Claude Code 2.1.332) and one live run on 2026-11-26.
import { insideRoot, realish, redact, sha256 } from "../lib/inputs.mjs";
import { runProcess, scrubEnv } from "../lib/proc.mjs";
import { applyAccount } from "../lib/accounts.mjs";

export const READ_TOOLS = ["Read", "Grep", "Glob"];
// StructuredOutput is how --json-schema returns the answer; it is not a file or network tool.
const ALLOWED_RUNTIME_TOOLS = [...READ_TOOLS, "StructuredOutput"];

/** argv for one attempt. The prompt goes on stdin, never on the command line. */
export function buildArgv(pin, jsonSchema) {
  return [
    "-p",
    "--model", pin.model,
    "--effort", pin.effort,
    "--output-format", "stream-json", "--verbose",          // per-event audit: init (tools, MCP, model), tool_use, result
    "--tools", READ_TOOLS.join(","),                         // only these built-in tools exist in the session
    "--allowedTools", READ_TOOLS.join(","),
    "--permission-mode", "dontAsk",                          // anything not allowed is denied, never prompted
    "--permission-prompts", "none",
    "--restricted",                                          // no code-running tools/WebFetch, ignore user/project/local settings, file tools confined to cwd
    "--safe-mode",                                           // no CLAUDE.md, skills, plugins, hooks, MCP, custom agents
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--setting-sources", "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--json-schema", JSON.stringify(jsonSchema),
  ];
}

/**
 * Minimal child environment: BASE_ENV, CLAUDE_CONFIG_DIR (auth location) and hosts.claude.env_passthrough. A pinned
 * account (run --plan) replaces the caller's CLAUDE_CONFIG_DIR, or removes it for the default login.
 */
export function buildEnv(base = process.env, passthrough = [], account = null) {
  const env = applyAccount(scrubEnv(base, ["CLAUDE_CONFIG_DIR", ...passthrough]), "claude", account);
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"; // no telemetry/autoupdate/error reporting traffic
  env.DISABLE_AUTOUPDATER = "1";
  return env;
}

/**
 * Brace alternatives of a glob ("{/etc/*,src/*}" -> ["/etc/*", "src/*"]), nested groups expanded, at most 64
 * results; null when there are more (the caller then decides with braceMayEscape, X24/A58).
 */
export function braceAlternatives(p, limit = 64) {
  const out = [];
  const expand = (s) => {
    if (out.length > limit) return;
    let depth = 0, open = -1;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "{") { if (depth++ === 0) open = i; }
      else if (s[i] === "}" && depth > 0 && --depth === 0) {
        const body = s.slice(open + 1, i), alts = [];
        let d = 0, start = 0;
        for (let k = 0; k <= body.length; k++) {
          if (k === body.length || (body[k] === "," && d === 0)) { alts.push(body.slice(start, k)); start = k + 1; }
          else if (body[k] === "{") d++;
          else if (body[k] === "}") d--;
        }
        for (const a of alts) expand(s.slice(0, open) + a + s.slice(i + 1));
        return;
      }
    }
    out.push(s);
  };
  expand(String(p));
  return out.length > limit ? null : out;
}

// Parse a glob into literal chars and brace groups, with the same matching rules as braceAlternatives
// (an unclosed "{" and a stray "}" are literal characters).
function braceTree(s) {
  const seq = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "{") { seq.push(s[i]); continue; }
    let depth = 0, close = -1;
    for (let j = i; j < s.length; j++) {
      if (s[j] === "{") depth++;
      else if (s[j] === "}" && depth > 0 && --depth === 0) { close = j; break; }
    }
    if (close === -1) { seq.push("{"); continue; }
    const body = s.slice(i + 1, close), alts = [];
    let d = 0, start = 0;
    for (let k = 0; k <= body.length; k++) {
      if (k === body.length || (body[k] === "," && d === 0)) { alts.push(body.slice(start, k)); start = k + 1; }
      else if (body[k] === "{") d++;
      else if (body[k] === "}") d--;
    }
    seq.push({ alts: alts.map(braceTree) });
    i = close;
  }
  return seq;
}

/**
 * Whether any brace alternative of a glob is absolute, starts with ~ or has a ".." component, decided without
 * enumerating the alternatives (any size; X24/A58): a small automaton run over every alternative at once.
 * States: S start, A after "/", D1 component ".", D2 component "..", O other; X = an escaping alternative.
 */
export function braceMayEscape(p) {
  const step = (st, c) => {
    if (st === "X") return "X";
    if (st === "S" && (c === "/" || c === "~")) return "X";
    if (c === "/") return st === "D2" ? "X" : "A";
    if (c === ".") return st === "S" || st === "A" ? "D1" : st === "D1" ? "D2" : "O";
    return "O";
  };
  const run = (states, seq) => {
    let cur = states;
    for (const n of seq) {
      if (typeof n === "string") cur = new Set([...cur].map((s) => step(s, n)));
      else { const next = new Set(); for (const alt of n.alts) for (const s of run(cur, alt)) next.add(s); cur = next; }
    }
    return cur;
  };
  const end = run(new Set(["S"]), braceTree(String(p)));
  return end.has("X") || end.has("D2");
}
const PATHISH = /^(\/|~)|(^|\/)\.\.(\/|$)/;

/** Parse stream-json output into an audit record. Pure; used by tests with fixtures. */
export function auditStream(stdout, snapshot, pin) {
  const a = { init: null, toolUses: [], assistantModels: [], assistantEvents: 0, assistantUnconfirmed: 0, denials: [], result: null, parseErrors: 0, reasons: [], warnings: [] };
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch { a.parseErrors++; continue; }
    if (m.type === "system" && m.subtype === "init") a.init = m;
    else if (m.type === "assistant") {
      a.assistantEvents++;
      // X1: an event that does not name its model is unconfirmed, never skipped.
      if (typeof m.message?.model === "string" && m.message.model) a.assistantModels.push(m.message.model);
      else a.assistantUnconfirmed++;
      for (const c of m.message?.content ?? []) if (c.type === "tool_use") a.toolUses.push({ id: c.id, name: c.name, input: c.input });
    } else if (m.type === "result") a.result = m;
  }
  if (a.parseErrors) a.reasons.push(`stream_parse_errors:${a.parseErrors}`); // a dropped line could be a tool_use
  const init = a.init;
  if (!init) a.reasons.push("no_init_event");
  else {
    if (!Array.isArray(init.tools)) a.reasons.push("init_tools_unreported");
    else {
      const extraTools = init.tools.filter((t) => !ALLOWED_RUNTIME_TOOLS.includes(t));
      if (extraTools.length) a.reasons.push(`tools_not_read_only:${extraTools.join(",")}`);
    }
    if (!Array.isArray(init.mcp_servers)) a.reasons.push("init_mcp_servers_unreported");
    else if (init.mcp_servers.length) a.reasons.push(`mcp_servers_present:${init.mcp_servers.map((s) => s.name ?? s).join(",")}`);
    if (init.permissionMode !== "dontAsk") a.reasons.push(`permission_mode:${init.permissionMode}`);
    if (typeof init.cwd !== "string") a.reasons.push("init_cwd_unreported");
    else if (realish(init.cwd) !== realish(snapshot)) a.reasons.push("cwd_not_snapshot");
  }
  const denied = new Set((a.result?.permission_denials ?? []).map((d) => d.tool_use_id));
  const paths = [];
  for (const t of a.toolUses) {
    if (!ALLOWED_RUNTIME_TOOLS.includes(t.name)) { a.reasons.push(`non_read_tool_call:${t.name}`); continue; }
    // A Glob pattern names files, so an absolute, ~ or .. pattern is audited like a path; so is each brace
    // alternative (A48: "{/etc/*,src/*}"). Grep's pattern is a regular expression matched against file contents
    // (its `path`/`glob` name the files), never a path.
    const globKey = t.name === "Glob" ? "pattern" : t.name === "Grep" ? "glob" : null;
    let globAlts = globKey && typeof t.input?.[globKey] === "string" ? braceAlternatives(t.input[globKey]) : [];
    if (globAlts === null) {
      // X24/A58: over 64 alternatives. A pattern whose alternatives are all relative without ".." is treated like
      // any relative glob; otherwise it is refused as a whole (no fabricated per-piece paths).
      globAlts = [];
      if (braceMayEscape(t.input[globKey])) {
        const why = `${t.input[globKey]} (over 64 brace alternatives, at least one absolute, ~ or ..)`;
        if (denied.has(t.id)) a.warnings.push(`unauditable glob denied by the host: ${why}`);
        else a.reasons.push(`tool_glob_unauditable:${why}`);
      }
    }
    const keys = ["file_path", "path", "notebook_path", ...(globAlts.some((x) => PATHISH.test(x)) ? [globKey] : [])];
    for (const k of keys) if (typeof t.input?.[k] === "string") {
      const v = t.input[k];
      const alts = k === globKey ? globAlts : [v];
      const inside = alts.every((x) => !/(^|\/)\.\.(\/|$)/.test(x) && !x.startsWith("~") && insideRoot(snapshot, x));
      paths.push({ tool: t.name, path: t.input[k], inside, denied: denied.has(t.id) });
      if (!inside && !denied.has(t.id)) a.reasons.push(`tool_read_outside_snapshot:${t.input[k]}`);
      if (!inside && denied.has(t.id)) a.warnings.push(`outside-snapshot read attempt denied by the host: ${t.input[k]}`);
    }
  }
  a.paths = paths;
  const r = a.result;
  if (!r) a.reasons.push("no_result_event");
  else if (r.is_error || r.subtype !== "success") a.reasons.push(`host_error:${r.subtype ?? "error"}`);
  const modelUsage = r?.modelUsage ?? {};
  a.reported = {
    model: init?.model ?? null,
    effort: null,
    source: "stream-json init.model; assistant message.model; result.modelUsage keys",
    modelUsageKeys: Object.keys(modelUsage),
    assistantModels: [...new Set(a.assistantModels)],
  };
  if (r && !Object.keys(modelUsage).includes(pin.model)) a.reasons.push(`pinned_model_not_in_modelUsage:${Object.keys(modelUsage).join(",")}`);
  // X31/X1: every assistant event of the review session must name the pinned model. Another model answered part of
  // the review (mismatch); an event without a model, or no assistant event at all, leaves the answer unconfirmed.
  if (r && !a.assistantEvents) a.reasons.push("no_assistant_event");
  if (a.assistantUnconfirmed) a.reasons.push(`assistant_model_unconfirmed:${a.assistantUnconfirmed}`);
  const otherAssistant = [...new Set(a.assistantModels.filter((m) => m !== pin.model))];
  if (otherAssistant.length) a.reasons.push(`assistant_model_mismatch:${otherAssistant.join(",")}`);
  // Aggregate usage may list other models: Claude Code runs a small model for internal steps (e.g. titles) that never
  // appear as assistant events of the session. Only a warning, because the per-event check above is strict (X1).
  const others = Object.keys(modelUsage).filter((k) => k !== pin.model);
  if (others.length) a.warnings.push(`host also used ${others.join(", ")} for internal steps (not the review model)`);
  a.usage = r ? { ...(r.usage ?? {}), total_cost_usd: r.total_cost_usd ?? null, num_turns: r.num_turns ?? null } : null;
  a.output = r?.structured_output ?? r?.result ?? null;
  return a;
}

/** Numeric usage fields summed over attempts (first-attempt usage is never dropped). */
export function sumUsage(list) {
  const out = {};
  for (const u of list.filter(Boolean)) for (const [k, v] of Object.entries(u)) if (typeof v === "number") out[k] = (out[k] ?? 0) + v;
  return Object.keys(out).length ? out : null;
}

export async function run(ctx) {
  const { input, pin, prompt, jsonSchema, validate, log } = ctx;
  const bin = pin.config.bin ?? "claude";
  const argv = buildArgv(pin, jsonSchema);
  // Evidence keeps long values as length + hash; the bypass guard in runProcess sees the full argv before spawn.
  const out = { argv: [bin, ...argv.map((x) => (x.length > 200 ? `<${x.length} chars sha256:${sha256(x)}>` : x))], attempts: [], reasons: [], warnings: [], toolAudit: [] };
  const deadline = Date.now() + pin.timeoutMs;
  const env = buildEnv(process.env, pin.envPassthrough ?? pin.config.env_passthrough ?? [], ctx.account);
  out.accountEnv = { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR ?? null };
  let text = prompt;
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = deadline - Date.now();
    if (attempt > 0 && remaining < 30_000) { out.reasons.push("timeout_before_retry"); break; }
    const label = attempt ? "retry" : "first";
    const p = await runProcess({ bin, args: argv, cwd: input.snapshot, env, input: text, timeoutMs: remaining });
    log(`${label}.stdout.jsonl`, redact(p.stdout));
    log(`${label}.stderr.log`, redact(p.stderr));
    const a = auditStream(p.stdout, input.snapshot, pin);
    const rec = { label, code: p.code, signal: p.signal, timedOut: p.timedOut, durationMs: p.durationMs, spawnError: p.spawnError, pipesAbandoned: p.pipesAbandoned, leftoversKilled: p.leftoversKilled, signals: p.signals, auditReasons: a.reasons, warnings: a.warnings, usage: a.usage, reported: a.reported };
    out.attempts.push(rec);
    out.toolAudit.push({ attempt: label, initTools: a.init?.tools ?? null, mcpServers: a.init?.mcp_servers ?? null, permissionMode: a.init?.permissionMode ?? null, toolCalls: a.toolUses.map((t) => t.name), paths: a.paths });
    // A2/A4: the final attempt's report. Any audit or model failure ends the loop, so the final attempt is the one that
    // carries a mismatch; every attempt's report also stays in attempts[].reported.
    out.reported = a.reported;
    out.usage = sumUsage(out.attempts.map((x) => x.usage));
    out.warnings.push(...a.warnings);
    if (p.spawnError) { out.reasons.push(`spawn_error:${p.spawnError}`); break; }
    // Withheld draft -> reviewIfIncomplete (schema-valid) or reviewDraftRawIfIncomplete (raw text), never merged.
    const draft = () => {
      const v = a.output ? validate(a.output) : { errors: ["no output"] };
      if (!v.errors.length) out.review = v.value;
      else if (a.output) out.draftRaw = redact(typeof a.output === "string" ? a.output : JSON.stringify(a.output)).slice(0, 200_000);
    };
    if (p.timedOut) { out.reasons.push("timeout"); draft(); break; }           // X23
    if (p.pipesAbandoned) { out.reasons.push("pipes_abandoned: a descendant kept the host's stdout/stderr open; the stream may be truncated"); draft(); break; }
    if (a.reasons.length) { out.reasons.push(...a.reasons); draft(); break; }   // audit failures are never retried
    if (a.reported.model !== pin.model) { out.reasons.push(`reported_model_mismatch:${a.reported.model}`); draft(); break; } // never retried on another model
    if (p.code !== 0) { out.reasons.push(`exit_code:${p.code}`); draft(); break; }
    const v = validate(a.output);
    rec.validation = v.errors;
    if (!v.errors.length) { out.review = v.value; break; }
    if (attempt === 1) { out.reasons.push("schema_invalid_after_retry"); draft(); break; } // A54
    text = `${prompt}\n\n=== CORRECTION ===\nA previous attempt at this review returned output that failed validation:\n- ${v.errors.join("\n- ")}\nPrevious output:\n${typeof a.output === "string" ? a.output : JSON.stringify(a.output)}\nReturn the corrected review JSON only.`;
  }
  out.effortReported = false;
  out.limits = ["Claude Code does not report the effort level it ran at; --effort is recorded as pinned only."];
  return out;
}
