import type { RunReport, ReportFinding } from "./types.js";
import { c, visibleLength } from "../ui/colors.js";
import { section, table, kv } from "../ui/box.js";

const sevColor: Record<string, (s: string) => string> = {
  must_fix: c.red,
  should_fix: c.yellow,
  nit: c.cyan,
  info: c.gray,
  optional: c.gray,
};

function statusBadge(f: ReportFinding): string {
  switch (f.deltaStatus) {
    case "new": return c.red("\u25CF new");
    case "still-present": return c.yellow("\u25CF still");
    case "resolved": return c.green("\u2714 resolved");
    case "unchanged": return c.gray("\u25CB unchanged");
    default: return "";
  }
}

function fmt(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "k";
  return String(n);
}

function dollars(n: number): string {
  if (n === 0) return c.dim("$0.0000");
  const s = "$" + n.toFixed(4);
  return n < 0.01 ? c.gray(s) : n < 0.1 ? c.yellow(s) : c.orange(s);
}

export function renderText(report: RunReport): string {
  const out: string[] = [];

  // Findings.
  out.push(section("findings"));
  if (report.findings.length === 0) {
    out.push(c.green("  \u2714 nothing flagged."));
  } else {
    const grouped = groupByDeltaStatus(report.findings);
    for (const [group, items] of grouped) {
      if (items.length === 0) continue;
      if (group) out.push("  " + c.bold(group) + c.gray("  (" + items.length + ")"));
      for (const f of items) {
        const loc = f.line != null ? `${f.file}:${f.line}` : f.file || c.dim("<CL-wide>");
        const sevColorFn = sevColor[f.severity] ?? c.yellow;
        const sev = sevColorFn(`[${f.severity}]`);
        const badge = statusBadge(f);
        out.push(`  ${c.bold(loc)}  ${sev}  ${c.cyan(f.ruleId)}` + (badge ? "  " + badge : ""));
        if (f.why) out.push("    " + c.gray("why: ") + f.why);
        if (f.snippet) out.push("    " + c.gray("    > ") + c.dim(f.snippet));
      }
      out.push("");
    }
  }
  out.push("");

  // Delta block.
  if (report.delta) {
    out.push(section(`delta vs ${report.delta.since}`));
    const rows = [
      { label: c.red("new"), n: String(report.delta.counts.new) },
      { label: c.yellow("still-present"), n: String(report.delta.counts.stillPresent) },
      { label: c.green("resolved"), n: String(report.delta.counts.resolved) },
      { label: c.gray("unchanged"), n: String(report.delta.counts.unchanged) },
    ];
    out.push(table(
      [
        { header: "status", key: "label", width: 20 },
        { header: "count", key: "n", align: "right", width: 10 },
      ],
      rows,
    ));
    out.push("");
  }

  // Summary panel.
  out.push(section("summary"));
  const S = report.summary;
  out.push("  " + kv("target", c.bold(report.target)));
  out.push("  " + kv("model",  c.magenta(report.model)));
  out.push("  " + kv("files",  String(S.files)));
  out.push("  " + kv("rules",
    `${c.bold(String(S.rulesRun))} ran, ` +
    c.green(`${S.clean} clean`) + ", " +
    (S.withFindings > 0 ? c.red(`${S.withFindings} flagged`) : c.gray(`${S.withFindings} flagged`)) + ", " +
    (S.errors > 0 ? c.red(`${S.errors} errors`) : c.gray(`${S.errors} errors`)) + ", " +
    (S.cached > 0 ? c.cyan(`${S.cached} cached`) : c.gray(`${S.cached} cached`)),
  ));
  out.push("  " + kv("wall", `${(report.wallMs / 1000).toFixed(1)}s   ${c.dim("(jobs=" + report.jobs + ")")}`));
  out.push("");

  // Usage table.
  out.push(section("usage"));
  const u = report.usage;
  out.push(table(
    [
      { header: "metric", key: "k", width: 18, color: c.gray },
      { header: "value",  key: "v", align: "right" },
    ],
    [
      { k: "input tokens",      v: fmt(u.input) },
      { k: "output tokens",     v: fmt(u.output) },
      { k: "cache read",        v: fmt(u.cacheRead) },
      { k: "cache write",       v: fmt(u.cacheWrite) },
      { k: "total tokens",      v: c.bold(fmt(u.input + u.output + u.cacheRead + u.cacheWrite)) },
      { k: "estimated cost",    v: dollars(u.cost) },
    ],
  ));

  // Per-rule table.
  if (report.perRule && report.perRule.length > 0) {
    out.push("");
    out.push(section("per-rule"));
    out.push(table(
      [
        { header: "rule", key: "rule" },
        { header: "runs", key: "runs", align: "right", width: 6 },
        { header: "in",   key: "in",   align: "right", width: 10 },
        { header: "out",  key: "out",  align: "right", width: 10 },
        { header: "cost", key: "cost", align: "right", width: 12 },
      ],
      report.perRule.map((r) => ({
        rule: c.cyan(r.ruleId),
        runs: String(r.runs),
        in: fmt(r.input),
        out: fmt(r.output),
        cost: dollars(r.cost),
      })),
    ));
  }

  return out.join("\n");
}

function groupByDeltaStatus(findings: ReportFinding[]): Array<[string, ReportFinding[]]> {
  const groups = new Map<string, ReportFinding[]>();
  for (const f of findings) {
    const g = f.deltaStatus ?? "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(f);
  }
  const order = ["new", "still-present", "resolved", "unchanged", ""];
  return order
    .filter((o) => groups.has(o))
    .map((o) => [o || "findings", groups.get(o)!]);
}

// Startup banner, printed before the run begins.
export function banner(target: string, model: string, kbRules: number, jobs: number): string {
  const parts = [
    c.magenta("\u25B6") + " " + c.bold("cl-agent-kb"),
    c.gray("|"),
    c.cyan(target),
    c.gray("|"),
    c.magenta(model),
    c.gray("|"),
    c.gray(`${kbRules} rule${kbRules === 1 ? "" : "s"}`),
    c.gray("|"),
    c.gray(`jobs=${jobs}`),
  ];
  const line = parts.join(" ");
  const w = Math.max(visibleLength(line), 40);
  const bar = c.gray("\u2501".repeat(w));
  return `${bar}\n${line}\n${bar}`;
}
