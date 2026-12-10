#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { minimatch } from "minimatch";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { loadKb, isClWideRule, ruleMatchesFile, extractWhy, type Rule, type Severity } from "./kb/load.js";
import { fetchKb } from "./kb/fetch.js";
import { collectLocalDiff, type LocalMode } from "./diff/local.js";
import { collectClDiff, type Auth } from "./diff/gerrit.js";
import type { CLContext, ChangedFile } from "./diff/types.js";
import { runRuleOnFile, runRuleOnCl, type RunResult, type SessionStatsLite } from "./run/session.js";
import { pool } from "./run/pool.js";
import {
  entryKey, fileSha, loadState, newState, saveState, snapshotState,
  stateLocationForCl, stateLocationForLocal,
  type StateEntry, type StateFile, type StateLocation,
} from "./state.js";
import { renderText, banner } from "./report/text.js";
import type { PerRuleUsage, ReportFinding, RunReport } from "./report/types.js";
import { Spinner, progressBar } from "./ui/spinner.js";
import { c } from "./ui/colors.js";

interface Args {
  // input
  staged: boolean;
  worktree: boolean;
  range?: string;
  cl?: number;
  from?: number;
  to?: number;
  host: string;
  // filters
  src?: string;
  rule: string[];
  files: string[];
  maxFiles: number;
  // model
  model?: string;
  thinking: "off" | "low" | "medium" | "high";
  listModels: boolean;
  // output
  json: boolean;
  verbose: boolean;
  usagePerRule: boolean;
  strict: boolean;
  strictDelta: boolean;
  jobs: number;
  dryRun: boolean;
  // state / delta
  resume: boolean;
  retryErrors: boolean;
  since?: string;
  stateDir?: string;
  // gerrit-only
  noCheckout: boolean;
  kbRef: string;
  auth: Auth;
  help: boolean;
  ai: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    staged: false, worktree: false,
    host: "chromium-review.googlesource.com",
    rule: [], files: [], maxFiles: 200,
    thinking: "off", listModels: false,
    json: false, verbose: false, usagePerRule: false,
    strict: false, strictDelta: false,
    jobs: 0, dryRun: false,
    resume: true, retryErrors: true,
    noCheckout: false, kbRef: "refs/heads/main",
    auth: "gitcookies", help: false, ai: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const next = () => argv[++i];
    const kv = (flag: string): string | undefined => {
      if (t === flag) return next();
      if (t.startsWith(flag + "=")) return t.slice(flag.length + 1);
      return undefined;
    };
    if (t === "--help" || t === "-h") { a.help = true; continue; }
    if (t === "--ai") { a.ai = true; continue; }
    if (t === "--staged") { a.staged = true; continue; }
    if (t === "--worktree") { a.worktree = true; continue; }
    let v: string | undefined;
    if ((v = kv("--range"))) { a.range = v; continue; }
    if ((v = kv("--cl"))) { a.cl = Number(v); continue; }
    if ((v = kv("--from"))) { a.from = Number(v); continue; }
    if ((v = kv("--to"))) { a.to = Number(v); continue; }
    if ((v = kv("--host"))) { a.host = v; continue; }
    if ((v = kv("--src"))) { a.src = v; continue; }
    if ((v = kv("--rule"))) { a.rule.push(v); continue; }
    if ((v = kv("--files"))) { a.files.push(v); continue; }
    if ((v = kv("--max-files"))) { a.maxFiles = Number(v); continue; }
    if ((v = kv("--model"))) { a.model = v; continue; }
    if ((v = kv("--thinking"))) { a.thinking = v as Args["thinking"]; continue; }
    if (t === "--list-models") { a.listModels = true; continue; }
    if (t === "--json") { a.json = true; continue; }
    if (t === "--verbose") { a.verbose = true; continue; }
    if (t === "--usage-per-rule") { a.usagePerRule = true; continue; }
    if (t === "--strict") { a.strict = true; continue; }
    if (t === "--strict-delta") { a.strictDelta = true; continue; }
    if ((v = kv("--jobs"))) { a.jobs = Number(v); continue; }
    if (t === "--dry-run") { a.dryRun = true; continue; }
    if (t === "--resume") { a.resume = true; continue; }
    if (t === "--no-resume") { a.resume = false; continue; }
    if (t === "--no-retry-errors") { a.retryErrors = false; continue; }
    if ((v = kv("--since"))) { a.since = v; continue; }
    if ((v = kv("--state-dir"))) { a.stateDir = v; continue; }
    if (t === "--no-checkout") { a.noCheckout = true; continue; }
    if ((v = kv("--kb-ref"))) { a.kbRef = v; continue; }
    if ((v = kv("--auth"))) { a.auth = v as Auth; continue; }
    throw new Error(`unknown arg: ${t}`);
  }
  return a;
}

const HELP = `
git cl-agent-kb -- run the public Chromium Code Review Agent KB against a
diff or a Gerrit CL.

Input (default: local vs @{upstream}):
  --staged                       git diff --cached
  --worktree                     git diff
  --range A..B                   explicit range
  --cl N [--from PS] [--to PS]   a Gerrit CL
  --host <gerrit>                default: chromium-review.googlesource.com

Gerrit-only:
  --no-checkout                  skip local repo, KB via gitiles + diff via REST
  --kb-ref <ref|sha>             KB pin, default refs/heads/main
  --auth <none|gitcookies|bearer>

Model (reuses ~/.pi/ auth):
  --model provider/id            e.g. google/gemini-2.5-pro
  --thinking <off|low|medium|high>
  --list-models                  print models with credentials

Filters:
  --src <chromium/src>           KB source checkout
  --rule <glob>                  repeatable; glob over rule ids
  --files <glob>                 repeatable; restrict to matching files
  --max-files N                  safety cap, default 200

State / delta:
  --resume / --no-resume         default: on
  --no-retry-errors              treat prior errors as done
  --since PS<N>                  compare against snapshot taken at that PS
  --state-dir <path>             override .git/cl-agent-kb/

Output:
  --json                         machine-readable
  --verbose                      stream progress
  --usage-per-rule               per-rule cost breakdown
  --strict                       should_fix fails the exit code
  --strict-delta                 still-present findings fail the exit code
  --jobs N                       concurrency
  --dry-run                      list (rule, file) pairs, no model calls

Agent-focused docs:
  --ai                           print a long, machine-friendly guide
                                 with invariants, recipes, JSON schema,
                                 exit codes, state-file layout
`.trim();

// Long form guide aimed at AI agents (Claude Code, pi, etc.) that want
// to drive this tool programmatically. Dense, example-heavy, no prose
// fluff. Printed verbatim so an agent can grep it.
const AI_GUIDE = `
# cl-agent-kb -- agent guide

## purpose

cl-agent-kb runs the public Chromium Code Review Agent knowledge base
(agents/knowledge_base/rules/**) against a diff and emits findings in
the same shape the live Gerrit agent uses. Treat it as a pre-flight
linter for CLs: run it, parse the JSON, fix the flagged lines, run
again to confirm "resolved".

## invariants

- one isolated AgentSession per (rule, file) pair. Rule bodies never
  mix in the model's context.
- state file keyed by sha256(rule_body) + sha256(new_content) + model
  id. same inputs -> cached, zero tokens, status "done" or "error".
- rule_sha changes when the KB updates; file_sha changes when the CL
  gets a new patchset. either invalidates the cache entry.
- exit code: 0 on no fatal findings; 1 otherwise. --strict promotes
  should_fix to fatal; --strict-delta also fails on still-present.
- the tool never writes to the chromium checkout. KB is read-only,
  diff is read-only.

## recipes (copy-paste)

### 1. one-liner: check the current branch pre-upload

    git cl-agent-kb --model anthropic/claude-sonnet-5 --json > kb.json
    jq '.findings[] | {file, line, rule:.ruleId, severity, why}' kb.json

### 2. check a Gerrit CL from an empty directory

    git cl-agent-kb --cl 8735821 --to 7 --no-checkout \\
      --model anthropic/claude-sonnet-5 --json

### 3. delta after pushing a new patchset (the "did I fix it?" loop)

    # before uploading PS8:
    git cl-agent-kb --cl 8735821 --to 7 --no-checkout --model <m>
    # after Gerrit accepts PS8:
    git cl-agent-kb --cl 8735821 --to 8 --since ps7 --no-checkout --model <m>
    # findings grouped as new|still-present|resolved|unchanged

### 4. iterate cheaply on one rule

    git cl-agent-kb --cl 8735821 --no-checkout \\
      --rule 'styleguide/cpp/headers/include-what-you-use' \\
      --model anthropic/claude-sonnet-5 --jobs 1

### 5. dry-run: see what would be audited, no model calls, no cost

    git cl-agent-kb --cl 8735821 --no-checkout --dry-run
    # output: "<rule-id>\\t<file>" lines, then "N pair(s) matched"

### 6. force a clean re-run (ignore cache)

    git cl-agent-kb --cl 8735821 --no-checkout --no-resume --model <m>

### 7. use a hand-authored or alternate KB

    # KB layout:  <src>/agents/knowledge_base/rules/<area>/<rule>.md
    # plus       <src>/agents/knowledge_base/rules/<area>/COMMON_METADATA
    git cl-agent-kb --cl 8735821 --no-checkout --src /path/to/alt-kb \\
      --model anthropic/claude-sonnet-5

### 8. list models that the local ~/.pi auth has credentials for

    git cl-agent-kb --list-models

## json output schema

    {
      "target": "cl:8735821 ps0..ps7" | "local:worktree" | ...,
      "model":  "anthropic/claude-sonnet-5",
      "jobs":   8,
      "wallMs": 3012,
      "summary": {
        "rulesRun": 12, "clean": 10, "withFindings": 2,
        "errors": 0, "cached": 0, "files": 4
      },
      "findings": [
        {
          "ruleId":   "styleguide/cpp/headers/include-what-you-use",
          "severity": "must_fix" | "should_fix" | "nit" | "info" | "optional",
          "file":     "components/foo/bar.cc",
          "line":     27 | null,
          "snippet":  "optional short excerpt",
          "why":      "one sentence citing the rule",
          "deltaStatus": "new" | "still-present" | "resolved" | "unchanged"
        }
      ],
      "delta": {                   // only when --since is used
        "since": "ps2",
        "counts": { "new": 1, "stillPresent": 1, "resolved": 4, "unchanged": 29 }
      },
      "usage": {
        "input": 184220, "output": 6112,
        "cacheRead": 48900, "cacheWrite": 0, "cost": 0.342
      },
      "perRule": [ { "ruleId", "input", "output", "cost", "runs" } ]
    }

## state file

    <repo>/.git/cl-agent-kb/cl-<N>.json          (in a checkout)
    <repo>/.git/cl-agent-kb/cl-<N>-ps<K>.json    (snapshot after run)
    ~/.cache/cl-agent-kb/state/cl-<N>.json       (no-checkout mode)

each entry:

    {
      "rule_id":   string,
      "rule_sha":  sha256 of rule body,
      "file":      repo-relative path, "" for CL-wide rules,
      "file_sha":  sha256 of file new content,
      "status":    "done" | "error" | "skipped",
      "severity":  Severity,
      "findings":  [{line, snippet, why, severity}],
      "stats":     {input, output, cacheRead, cacheWrite, cost},
      "error?":    string
    }

## recovery / debugging

- "non-json reply": model answered in prose, treated as no-finding and
  flagged with status=error. Rerun with --no-retry-errors to accept,
  or --rule <that-id> --jobs 1 --verbose to inspect.
- 401 from Gerrit: pass --auth none for public CLs.
- 429 from gitiles during KB fetch: retried automatically with
  exponential backoff; if it persists, use --src <chromium/src>.
- model not available: --list-models and pick one that prints.

## cost tips

- --rule to shrink the (rule, file) matrix is the single biggest win.
- --dry-run first to count pairs. pairs x ~$0.02-0.10 is a rough upper
  bound per sonnet-5 run.
- caching works on content. same CL, same model, same rule body =>
  second run is free except for pairs you changed.
- --jobs 8 saturates most APIs; raising it rarely helps wall time.
`.trim();

function fail(msg: string): never {
  process.stderr.write(`cl-agent-kb: ${msg}\n`);
  process.exit(2);
}

function findChromiumSrc(start: string): string | undefined {
  let d = start;
  while (true) {
    if (fs.existsSync(path.join(d, "DEPS")) && fs.existsSync(path.join(d, ".gn"))) return d;
    const up = path.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
}

function findGitRoot(start: string): string | undefined {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: start, encoding: "utf8" });
  if (r.status === 0) return r.stdout.trim();
  return undefined;
}

function currentBranch(cwd: string): string {
  const r = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "HEAD";
}

function detectLocalMode(a: Args): LocalMode | undefined {
  if (a.range) return { kind: "range", range: a.range };
  if (a.staged) return { kind: "staged" };
  if (a.worktree) return { kind: "worktree" };
  return { kind: "upstream" };
}

function matchRuleGlob(rule: Rule, globs: string[]): boolean {
  if (globs.length === 0) return true;
  return globs.some((g) => minimatch(rule.id, g));
}

function matchFileGlob(file: string, globs: string[]): boolean {
  if (globs.length === 0) return true;
  return globs.some((g) => minimatch(file, g, { matchBase: true }));
}

function parseModel(s: string | undefined): { provider: string; id: string } | undefined {
  if (!s) return undefined;
  const slash = s.indexOf("/");
  if (slash === -1) return undefined;
  return { provider: s.slice(0, slash), id: s.slice(slash + 1) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(HELP + "\n");
    return;
  }
  if (args.ai) {
    process.stdout.write(AI_GUIDE + "\n");
    return;
  }

  const modelRuntime = await ModelRuntime.create();
  if (args.listModels) {
    const avail = await modelRuntime.getAvailable();
    for (const m of avail) process.stdout.write(`${m.provider}/${m.id}\n`);
    return;
  }

  // Resolve input source.
  const cwd = process.cwd();
  const gitRoot = findGitRoot(cwd);
  const noCheckout = args.noCheckout || (args.cl !== undefined && !gitRoot && !args.src);

  // Resolve KB source.
  let kbDir: string;
  if (args.src) {
    kbDir = path.join(args.src, "agents", "knowledge_base");
  } else if (noCheckout) {
    kbDir = await fetchKb(args.kbRef);
  } else {
    const chromium = findChromiumSrc(cwd);
    if (!chromium) {
      fail("no chromium checkout found; pass --src <path> or --no-checkout");
    }
    kbDir = path.join(chromium!, "agents", "knowledge_base");
  }
  const spinner = new Spinner();
  if (!args.json) spinner.start(c.cyan("loading knowledge base"));
  if (args.verbose) process.stderr.write(`kb: ${kbDir}\n`);

  // Resolve CL context.
  let ctx: CLContext;
  if (args.cl !== undefined) {
    ctx = await collectClDiff({
      num: args.cl,
      from: args.from,
      to: args.to,
      host: args.host,
      auth: args.auth,
    });
  } else {
    if (!gitRoot) fail("not inside a git checkout; use --cl or cd into a repo");
    const mode = detectLocalMode(args)!;
    ctx = await collectLocalDiff(gitRoot!, mode);
  }
  if (!args.json) spinner.update(c.cyan("resolving diff"), ctx.label);
  if (args.verbose) process.stderr.write(`target: ${ctx.label}, files: ${ctx.files.length}\n`);
  if (ctx.files.length > args.maxFiles) {
    fail(`too many files (${ctx.files.length} > --max-files ${args.maxFiles})`);
  }

  // Load KB.
  if (!args.json) spinner.update(c.cyan("parsing rules"), kbDir);
  const kb = await loadKb(kbDir);
  const allRules = Array.from(kb.rules.values()).filter((r) => matchRuleGlob(r, args.rule));
  if (allRules.length === 0) fail("no rules matched --rule filter");

  // Build (rule, file) worklist.
  interface Pair { rule: Rule; file: ChangedFile | null; key: string; fileShaVal: string; }
  const pairs: Pair[] = [];
  const filtered = ctx.files.filter((f) => matchFileGlob(f.path, args.files));
  for (const rule of allRules) {
    if (isClWideRule(rule)) {
      pairs.push({ rule, file: null, key: entryKey(rule.id, ""), fileShaVal: fileSha(ctx.wholeDiff) });
      continue;
    }
    for (const f of filtered) {
      if (ruleMatchesFile(rule, f.path, f.newContent)) {
        pairs.push({ rule, file: f, key: entryKey(rule.id, f.path), fileShaVal: fileSha(f.newContent) });
      }
    }
  }

  if (args.dryRun) {
    spinner.stop();
    for (const p of pairs) {
      process.stdout.write(`${c.cyan(p.rule.id)}  ${c.gray("→")}  ${p.file ? p.file.path : c.dim("<CL-wide>")}\n`);
    }
    process.stdout.write(`\n${c.bold(String(pairs.length))} pair(s) matched\n`);
    return;
  }

  // Resolve model.
  const parsed = parseModel(args.model);
  let modelId = parsed;
  if (!modelId) {
    const avail = await modelRuntime.getAvailable();
    if (avail.length === 0) fail("no model configured; run `pi auth login` or pass --model");
    modelId = { provider: avail[0].provider, id: avail[0].id };
    if (args.verbose) process.stderr.write(`model (auto): ${modelId.provider}/${modelId.id}\n`);
  }

  // State file.
  const loc: StateLocation =
    ctx.cl ? stateLocationForCl(gitRoot, ctx.cl.num) :
    stateLocationForLocal(gitRoot!, currentBranch(cwd));
  const modelStr = `${modelId.provider}/${modelId.id}`;
  let state = args.resume ? await loadState(loc.file) : undefined;
  if (!state || state.model !== modelStr) {
    const target: StateFile["target"] = ctx.cl
      ? { kind: "cl", num: ctx.cl.num, from: ctx.cl.from, to: ctx.cl.to }
      : { kind: "local", label: ctx.label };
    state = newState(target, modelStr);
  }

  // Load prior snapshot for --since.
  let prior: StateFile | undefined;
  if (args.since) {
    const p = loc.snapshotFor(args.since);
    prior = await loadState(p);
    if (!prior) fail(`no snapshot at ${p}; cannot compute --since ${args.since}`);
  }

  // Execute.
  const jobs = args.jobs > 0 ? args.jobs : Math.min(8, Math.max(1, pairs.length));
  const start = Date.now();
  let cachedCount = 0;
  if (!args.json) {
    spinner.stop();
    process.stderr.write(banner(ctx.label, modelStr, pairs.length, jobs) + "\n");
    spinner.start(c.cyan("auditing"));
  }

  await pool(pairs, jobs, async (p) => {
    const existing = state!.entries[p.key];
    const canResume =
      existing &&
      existing.rule_sha === p.rule.bodySha &&
      existing.file_sha === p.fileShaVal &&
      (existing.status === "done" || (existing.status === "error" && !args.retryErrors));
    if (canResume) {
      cachedCount++;
      if (args.verbose) process.stderr.write(`cached: ${p.rule.id} ${p.file?.path ?? "<CL>"}\n`);
      return;
    }
    let result: RunResult;
    try {
      if (p.file) {
        result = await runRuleOnFile(p.rule, p.file, { modelRuntime, modelId: modelId!, thinkingLevel: args.thinking });
      } else {
        result = await runRuleOnCl(p.rule, ctx.wholeDiff, ctx.files, { modelRuntime, modelId: modelId!, thinkingLevel: args.thinking });
      }
    } catch (e) {
      const entry: StateEntry = {
        rule_id: p.rule.id, rule_sha: p.rule.bodySha,
        file: p.file?.path ?? "", file_sha: p.fileShaVal,
        status: "error", severity: p.rule.severity,
        findings: [], stats: zero(),
        error: (e as Error).message,
      };
      state!.entries[p.key] = entry;
      await saveState(loc.file, state!);
      return;
    }
    const entry: StateEntry = {
      rule_id: p.rule.id, rule_sha: p.rule.bodySha,
      file: p.file?.path ?? "", file_sha: p.fileShaVal,
      status: result.error ? "error" : "done",
      severity: p.rule.severity,
      findings: result.findings.map((f) => ({ ...f, severity: p.rule.severity })),
      stats: result.stats,
      error: result.error,
    };
    state!.entries[p.key] = entry;
    await saveState(loc.file, state!);
  }, (done, total) => {
    if (args.json) return;
    spinner.update(c.cyan("auditing"), progressBar(done, total));
  });
  spinner.stop();

  state.finished_at = new Date().toISOString();
  await saveState(loc.file, state);

  // Snapshot for --since users.
  if (ctx.cl) await snapshotState(loc, ctx.cl.to);

  // Build report.
  const findings: ReportFinding[] = [];
  const perRule = new Map<string, PerRuleUsage>();
  const totals: SessionStatsLite = zero();
  let errors = 0;
  const pairsWithFindings = new Set<string>();

  for (const p of pairs) {
    const e = state.entries[p.key];
    if (!e) continue;
    if (e.status === "error") errors++;
    totals.input += e.stats.input;
    totals.output += e.stats.output;
    totals.cacheRead += e.stats.cacheRead;
    totals.cacheWrite += e.stats.cacheWrite;
    totals.cost += e.stats.cost;
    const pr = perRule.get(p.rule.id) ?? { ruleId: p.rule.id, input: 0, output: 0, cost: 0, runs: 0 };
    pr.input += e.stats.input;
    pr.output += e.stats.output;
    pr.cost += e.stats.cost;
    pr.runs++;
    perRule.set(p.rule.id, pr);
    if (e.findings.length > 0) pairsWithFindings.add(p.key);
    const why = extractWhy(p.rule.body);
    for (const f of e.findings) {
      findings.push({
        ruleId: p.rule.id,
        severity: p.rule.severity,
        file: p.file?.path ?? "",
        line: f.line,
        snippet: f.snippet,
        why: f.why || why,
        deltaStatus: prior ? classifyDelta(prior, p.key, e) : undefined,
      });
    }
  }

  // Compute delta counts (resolved = key had findings before, none now).
  let deltaBlock: RunReport["delta"] | undefined;
  if (prior) {
    const counts = { new: 0, stillPresent: 0, resolved: 0, unchanged: 0 };
    for (const f of findings) {
      if (f.deltaStatus === "new") counts.new++;
      else if (f.deltaStatus === "still-present") counts.stillPresent++;
      else if (f.deltaStatus === "unchanged") counts.unchanged++;
    }
    for (const [k, prev] of Object.entries(prior.entries)) {
      const now = state.entries[k];
      if (prev.findings.length > 0 && (!now || now.findings.length === 0)) {
        counts.resolved++;
        findings.push({
          ruleId: prev.rule_id,
          severity: prev.severity,
          file: prev.file,
          line: prev.findings[0]?.line ?? null,
          why: prev.findings[0]?.why ?? "",
          deltaStatus: "resolved",
        });
      }
    }
    deltaBlock = { since: args.since!, counts };
  }

  const clean = pairs.length - pairsWithFindings.size - errors;

  const report: RunReport = {
    target: ctx.label,
    model: modelStr,
    jobs,
    wallMs: Date.now() - start,
    summary: {
      rulesRun: pairs.length,
      clean,
      withFindings: pairsWithFindings.size,
      errors,
      cached: cachedCount,
      files: ctx.files.length,
    },
    findings,
    delta: deltaBlock,
    usage: totals,
    perRule: args.usagePerRule ? Array.from(perRule.values()).sort((a, b) => b.cost - a.cost) : undefined,
  };

  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    process.stdout.write(renderText(report) + "\n");
  }

  const exit = computeExit(report, args);
  process.exit(exit);
}

function zero(): SessionStatsLite {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function classifyDelta(prior: StateFile, key: string, cur: StateEntry): ReportFinding["deltaStatus"] {
  const prev = prior.entries[key];
  if (!prev) return "new";
  if (prev.rule_sha === cur.rule_sha && prev.file_sha === cur.file_sha) return "unchanged";
  if (prev.findings.length > 0 && cur.findings.length > 0) return "still-present";
  if (prev.findings.length === 0 && cur.findings.length > 0) return "new";
  return "new";
}

function computeExit(r: RunReport, a: Args): number {
  const sev = (s: Severity) => (s === "must_fix" ? 2 : s === "should_fix" ? 1 : 0);
  const threshold = a.strict ? 1 : 2;
  for (const f of r.findings) {
    if (f.deltaStatus === "resolved" || f.deltaStatus === "unchanged") continue;
    if (sev(f.severity) >= threshold) return 1;
    if (a.strictDelta && f.deltaStatus === "still-present") return 1;
  }
  return 0;
}

main().catch((e) => {
  process.stderr.write(`cl-agent-kb: ${(e as Error).stack || (e as Error).message}\n`);
  process.exit(2);
});
