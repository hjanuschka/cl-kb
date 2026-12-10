import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { parse as parseYaml } from "yaml";
import { parseMetadata } from "./metadata.js";

// The KB occasionally uses PCRE inline flags (notably `(?i)`) that JS
// RegExp does not accept. Translate them to flags and swallow any regex
// that still fails to compile: one bad trigger must not take down the
// whole loader.
function compileRegex(src: string): RegExp | undefined {
  let flags = "";
  let body = src.replace(/\(\?([imsx]+)\)/g, (_m, f: string) => {
    for (const ch of f) if (!flags.includes(ch)) flags += ch;
    return "";
  });
  // JS regex does not accept `x` or `s` across all runtimes; keep only
  // flags Node's RegExp understands.
  const jsFlags = flags.split("").filter((c) => "imsu".includes(c)).join("");
  try {
    return new RegExp(body, jsFlags);
  } catch {
    return undefined;
  }
}

export type Severity = "must_fix" | "should_fix" | "nit" | "info" | "optional";

export interface RuleTrigger {
  pathExpression?: RegExp;
  contentPatterns: RegExp[];
}

export interface Rule {
  id: string;
  absPath: string;
  kbRelPath: string; // path relative to KB root, matches COMMON_METADATA `rules:`
  rubric?: string;
  severity: Severity;
  body: string;         // post-frontmatter markdown body, verbatim
  bodySha: string;
  triggers: RuleTrigger[];
}

export interface Kb {
  rootDir: string;      // the KB "rules/" root parent (the `agents/knowledge_base/` dir)
  rules: Map<string, Rule>;
}

function splitFrontmatter(src: string): { meta: Record<string, unknown>; body: string } {
  if (!src.startsWith("---")) return { meta: {}, body: src };
  const end = src.indexOf("\n---", 3);
  if (end === -1) return { meta: {}, body: src };
  const yaml = src.slice(3, end).trim();
  const body = src.slice(end + 4).replace(/^\s*\n/, "");
  let meta: Record<string, unknown> = {};
  try {
    const parsed = parseYaml(yaml);
    if (parsed && typeof parsed === "object") meta = parsed as Record<string, unknown>;
  } catch {
    // Treat a malformed frontmatter as empty; the body is still usable.
  }
  return { meta, body };
}

async function readIfExists(p: string): Promise<string | undefined> {
  try {
    return await fs.readFile(p, "utf8");
  } catch {
    return undefined;
  }
}

async function walkDirs(root: string): Promise<string[]> {
  const out: string[] = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    out.push(dir);
    for (const e of entries) {
      if (e.isDirectory()) stack.push(path.join(dir, e.name));
    }
  }
  return out;
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

// Load every rule under <kbDir>/rules/, keyed by its `name:` frontmatter id
// (falling back to the path-derived slug when the frontmatter is missing).
export async function loadKb(kbDir: string): Promise<Kb> {
  const rulesRoot = path.join(kbDir, "rules");
  const rules = new Map<string, Rule>();

  const dirs = await walkDirs(rulesRoot);
  const groupByRulePath = new Map<string, RuleTrigger[]>();

  for (const dir of dirs) {
    const metaPath = path.join(dir, "COMMON_METADATA");
    const metaSrc = await readIfExists(metaPath);
    if (!metaSrc) continue;
    const metadata = parseMetadata(metaSrc);
    for (const g of metadata.groups) {
      const trigger: RuleTrigger = {
        pathExpression: g.pathExpression ? compileRegex(g.pathExpression) : undefined,
        contentPatterns: g.contentPatterns
          .map((r) => compileRegex(r))
          .filter((r): r is RegExp => r !== undefined),
      };
      if (g.pathExpression && !trigger.pathExpression) continue;
      for (const r of g.rules) {
        const list = groupByRulePath.get(r) ?? [];
        list.push(trigger);
        groupByRulePath.set(r, list);
      }
    }
  }

  for (const dir of dirs) {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      const abs = path.join(dir, e.name);
      const src = await fs.readFile(abs, "utf8");
      const { meta, body } = splitFrontmatter(src);
      // COMMON_METADATA entries are keyed by the full chromium path
      // `agents/knowledge_base/rules/...`, regardless of where the KB
      // tree lives on disk, so reconstruct that from the on-disk path.
      const relToKb = path.relative(kbDir, abs); // rules/<area>/<rule>.md
      const metaKey = path.posix.join("agents/knowledge_base", relToKb.split(path.sep).join("/"));
      const triggers = groupByRulePath.get(metaKey) ?? [];
      const slug = path.basename(e.name, ".md");
      const id = typeof meta.name === "string" ? meta.name : slug;
      const severity = (typeof meta.severity === "string" ? meta.severity : "should_fix") as Severity;
      const rubric = typeof meta.rubric === "string" ? meta.rubric : undefined;
      rules.set(id, {
        id,
        absPath: abs,
        kbRelPath: metaKey,
        rubric,
        severity,
        body,
        bodySha: sha256(body),
        triggers,
      });
    }
  }

  return { rootDir: kbDir, rules };
}

export function ruleMatchesFile(rule: Rule, filePath: string, fileContent: string): boolean {
  if (rule.triggers.length === 0) return false;
  for (const t of rule.triggers) {
    if (t.pathExpression && !t.pathExpression.test(filePath)) continue;
    if (t.contentPatterns.some((re) => !re.test(fileContent))) continue;
    return true;
  }
  return false;
}

// CL-wide = rule whose every trigger lacks a path_expression.
export function isClWideRule(rule: Rule): boolean {
  if (rule.triggers.length === 0) return false;
  return rule.triggers.every((t) => !t.pathExpression);
}

// A rule-body one-liner extracted from the "**Why.**" paragraph, for reports.
export function extractWhy(body: string): string {
  const m = body.match(/\*\*Why\.\*\*\s+([^\n]+(?:\n(?!\n|##|\*\*)[^\n]+)*)/);
  if (!m) return "";
  return m[1].replace(/\s+/g, " ").trim();
}
