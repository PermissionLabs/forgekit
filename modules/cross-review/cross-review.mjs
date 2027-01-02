#!/usr/bin/env node
// cross-review: host-neutral cross-review runner (zero dependencies, Node >= 20).
//
//   cross-review.mjs plan  --author <host> --paths-from <diff|list> [--dimensions a,b] [--usage <usage.json>] [--prior <findings.json>] [--no-user] [--out <file>] [--repo <dir>] [--policy <file>] [--account-home <provider:n>=<dir>|default]...
//   cross-review.mjs run   --host <host> --rev <sha> --diff <patch> --scope <a,b|@list> --brief <md> --out <dir>
//                          [--repo <dir>] [--dimensions a,b] [--context <a,b|@list>] [--checklist <path>]... [--prior <findings.json> --dispositions <file>] [--id-start <n>] [--policy <file>]
//                          [--plan <plan.json> [--account <provider:n>]]  (run on the account the plan chose, or on another one from it)
//   cross-review.mjs merge --review <run dir|evidence.json> --review <...> [--out <file>] [--repo <dir>] [--line-window <n>]
//                          (only runs whose evidence.json says status=complete are merged)
//
// Exit codes: plan ok=0 ask=3 blocked=4; run complete=0 incomplete=1; merge all-complete=0 some-incomplete=1; usage error=2.
// --out is refused when it is tracked (or holds tracked files) in its own repository or in --repo.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultPolicyPath, HOSTS, loadPolicy } from "./lib/policy.mjs";
import { pathsFromDiffText, planForInstallation } from "./lib/plan.mjs";
import { readList, realish, sha256 } from "./lib/inputs.mjs";
import { runReview, summarize } from "./lib/run.mjs";
import { accountFromPlan, parseAccountHomes } from "./lib/accounts.mjs";
import { loadReviewEntry, mergeReviews } from "./lib/merge.mjs";

// Flags per command: value flags, repeatable value flags, boolean flags. Anything else is a usage error.
export const SPEC = {
  plan: { values: ["author", "dimensions", "paths-from", "usage", "out", "policy", "repo", "prior"], multi: ["account-home"], bool: ["no-user"] },
  run: { values: ["host", "rev", "diff", "scope", "brief", "out", "repo", "dimensions", "context", "prior", "dispositions", "id-start", "policy", "plan", "account"], multi: ["checklist"], bool: [] },
  merge: { values: ["out", "line-window", "repo"], multi: ["review"], bool: [] },
};

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = { _cmd: cmd };
  if (cmd === undefined || cmd === "help" || cmd === "--help") return { _cmd: cmd === undefined ? undefined : "help", help: true };
  const spec = SPEC[cmd];
  if (!spec) throw new Error(`unknown command ${cmd} (plan | run | merge)`);
  for (const k of spec.multi) o[k] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const k = a.slice(2);
    if (k === "help") { o.help = true; continue; }
    if (spec.bool.includes(k)) { o[k] = true; continue; }
    const isMulti = spec.multi.includes(k);
    if (!isMulti && !spec.values.includes(k)) throw new Error(`unknown option --${k} for ${cmd}`);
    const v = rest[i + 1];
    if (v === undefined || (v.startsWith("--") && v !== "--")) throw new Error(`--${k} needs a value`);
    if (isMulti) o[k].push(v);
    else if (o[k] !== undefined) throw new Error(`--${k} given twice`);
    else o[k] = v;
    i++;
  }
  return o;
}
const need = (o, k) => { if (!o[k] || (Array.isArray(o[k]) && !o[k].length)) throw new Error(`--${k} is required`); return o[k]; };
const positiveInt = (s, k) => { const n = Number(s); if (!Number.isInteger(n) || n < 1) throw new Error(`--${k} must be a positive integer`); return n; };
const csv = (s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : []);

/**
 * An output location must not be tracked inside a repository (evidence is local and untracked). It is checked
 * against every repository it could land in: the one containing the output path itself (nearest existing
 * ancestor), and `repo` when given (--repo, or the run's target repo). Inside a work tree the path must be
 * git-ignored (checked against the index, so a tracked file never passes), never under .git, and an output
 * directory must not contain tracked files (an ignored directory can still hold force-added ones).
 */
// A82: a `.git` component in any letter case (case-insensitive volumes resolve `.GIT` to the git directory).
const hasGitDir = (p) => p.split(path.sep).some((c) => c.toLowerCase() === ".git");
export function checkOut(repo, out, { dir = true } = {}) {
  const abs = path.resolve(out);
  const realAbs = realish(abs);
  if (!realAbs) throw new Error(`--out ${out}: cannot resolve the path`);
  // Never under a .git directory, whether or not a work tree can be found for it (A10: `git rev-parse` fails inside .git).
  if (hasGitDir(abs) || hasGitDir(realAbs)) throw new Error(`--out ${out} is inside a .git directory; use an untracked location (e.g. .context/ or a temp dir)`);
  const git = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const topOf = (d) => { try { return realish(git(d, ["rev-parse", "--show-toplevel"]).trim()); } catch { return null; } };
  let anc = realAbs;
  while (!fs.existsSync(anc) && path.dirname(anc) !== anc) anc = path.dirname(anc);
  if (!fs.statSync(anc).isDirectory()) anc = path.dirname(anc);
  const tops = new Set([topOf(anc), repo ? topOf(repo) : null].filter(Boolean));
  const bad = () => new Error(`--out ${out} is inside the repository and not git-ignored; use an untracked location (e.g. .context/ or a temp dir)`);
  for (const realTop of tops) {
    if (realAbs !== realTop && !realAbs.startsWith(realTop + path.sep)) continue;
    const rel = path.relative(realTop, realAbs);
    if (!rel || hasGitDir(rel)) throw bad();
    try { execFileSync("git", ["-C", realTop, "check-ignore", "-q", "--", dir ? rel + "/" : rel], { stdio: "ignore" }); }
    catch { throw bad(); }
    let tracked = "";
    try { tracked = git(realTop, ["ls-files", "-z", "--", rel]); } catch { throw bad(); }
    if (tracked.length) throw new Error(`--out ${out} contains or is a tracked file (${tracked.split("\0")[0]}); use an untracked location`);
  }
}

// The usage text is the leading comment block (after the shebang), however many lines it has.
export const HELP = () => {
  const lines = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1);
  const n = lines.findIndex((l) => !l.startsWith("//"));
  return lines.slice(0, n === -1 ? lines.length : n).map((l) => l.replace(/^\/\/ ?/, "")).join("\n");
};

/**
 * { text, savedAt } of a file another program may save again at any moment. The time is taken first, and both come
 * from one descriptor (a file renamed over this one does not mix in), so the time can only be too old for the text.
 */
function readSaved(file) {
  const fd = fs.openSync(file, "r");
  try {
    const savedAt = fs.fstatSync(fd).mtimeMs;
    return { text: fs.readFileSync(fd, "utf8"), savedAt };
  } finally { fs.closeSync(fd); }
}

export async function main(argv = process.argv.slice(2)) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(`cross-review: ${e.message}`); return 2; }
  if (o.help) { console.log(HELP()); return o._cmd === undefined ? 2 : 0; }
  try {
    if (o._cmd === "merge") {
      const entries = need(o, "review").map(loadReviewEntry);
      const m = mergeReviews(entries, { lineWindow: o["line-window"] ? positiveInt(o["line-window"], "line-window") : 3 });
      // X32: write to the same lexically resolved path checkOut checked (never re-resolve `link/..` through a symlink).
      if (o.out) { const outFile = path.resolve(o.out); checkOut(o.repo ?? null, outFile, { dir: false }); fs.writeFileSync(outFile, JSON.stringify(m, null, 2)); }
      console.log(m.text);
      return entries.every((e) => e.status === "complete") ? 0 : 1;
    }
    let policy, policyPath;
    ({ policy, path: policyPath } = loadPolicy(o.policy ?? defaultPolicyPath()));
    const dims = csv(o.dimensions);
    if (o._cmd === "plan") {
      const author = need(o, "author");
      const diffText = fs.readFileSync(need(o, "paths-from"), "utf8");
      const paths = pathsFromDiffText(diffText);
      const saved = o.usage ? readSaved(o.usage) : null;
      const usage = saved ? JSON.parse(saved.text) : null;
      const outFile = o.out ? path.resolve(o.out) : null; // X32: the checked path is the written path
      if (outFile) checkOut(o.repo ?? null, outFile, { dir: false });
      // File sizes from the working tree (when present) so the Antigravity estimate splits by bytes like the run (A63).
      const repoDir = path.resolve(o.repo ?? ".");
      const files = paths.map((p) => { let bytes = 0; try { bytes = fs.statSync(path.join(repoDir, p)).size; } catch {} return { path: p, bytes }; });
      if (o.prior) fs.accessSync(o.prior, fs.constants.R_OK);
      const p = planForInstallation({ accountHomes: parseAccountHomes(o["account-home"]), usageSavedAt: saved ? saved.savedAt : null, policy, author, dimensions: dims.length ? dims : policy.default_dimensions ?? [], paths, usage, noUser: !!o["no-user"], files, rereview: !!o.prior, diffBytes: /^diff --git /m.test(diffText) ? Buffer.byteLength(diffText) : Infinity });
      if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(p, null, 2)); }
      console.log(JSON.stringify(p, null, 2));
      return p.status === "ok" ? 0 : p.status === "ask" ? 3 : 4;
    }
    // run
    const host = need(o, "host");
    if (!HOSTS.includes(host)) throw new Error(`--host must be one of ${HOSTS.join(", ")}`);
    const repo = path.resolve(o.repo ?? ".");
    const out = path.resolve(need(o, "out"));
    checkOut(repo, out);
    const dimensions = dims.length ? dims : policy.default_dimensions;
    if (!dimensions?.length) throw new Error("no --dimensions and the policy has no default_dimensions");
    if (o.account && !o.plan) throw new Error("--account needs --plan (the plan says where each account lives)");
    let account; // unset: the caller's own login
    if (o.plan) {
      const text = fs.readFileSync(o.plan, "utf8");
      let saved;
      try { saved = JSON.parse(text); } catch (e) { throw new Error(`cannot read --plan ${o.plan}: ${e.message}`); }
      account = { ...accountFromPlan(saved, host, o.account), plan: { path: path.resolve(o.plan), sha256: sha256(text) } };
    }
    const ev = await runReview({
      host, repo, rev: need(o, "rev"), diff: need(o, "diff"), scope: readList(need(o, "scope")), context: readList(o.context),
      checklist: o.checklist, brief: need(o, "brief"), out, dimensions,
      prior: o.prior, dispositions: o.dispositions, idStart: o["id-start"] ? positiveInt(o["id-start"], "id-start") : undefined, account,
    }, policy, policyPath);
    console.log(summarize(ev, path.join(out, "evidence.json")));
    return ev.status === "complete" ? 0 : 1;
  } catch (e) {
    console.error(`cross-review: ${e.message}`);
    return 2;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main().then((code) => process.exit(code));
}
