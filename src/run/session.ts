import { createAgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Rule } from "../kb/load.js";
import type { ChangedFile } from "../diff/types.js";

export interface RawFinding {
  line: number | null;
  snippet?: string;
  why: string;
}

export interface SessionStatsLite {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

export interface RunResult {
  findings: RawFinding[];
  stats: SessionStatsLite;
  rawText: string;
  error?: string;
}

const SYSTEM_PREAMBLE = `
You are "Chromium Code Review Agent (KB auditor)". A single knowledge-base
rule and either a changed file or a whole-CL diff will follow. Decide,
strictly, whether the change violates the rule.

Reply with one line of JSON, nothing else:

  {"violations":[{"line":<int-or-null>,"snippet":"...","why":"..."}]}

- Empty list means no violation.
- "line" is 1-based in the file's new content (or null for CL-wide rules).
- "why" is one sentence citing the rule.
- Do not invent violations. If the rule does not apply, return an empty list.
- Do not output prose, markdown, or commentary.
`.trim();

function userPromptForFile(rule: Rule, file: ChangedFile): string {
  const diff = file.hunks.map((h) => h.patch).join("\n");
  return [
    `# Rule: ${rule.id}`,
    "",
    rule.body,
    "",
    "# File: " + file.path + ` (status=${file.status})`,
    "",
    "## Changed hunks (unified diff)",
    "```diff",
    diff.trim() || "(no hunks)",
    "```",
    "",
    "## Full new content",
    "```",
    file.newContent,
    "```",
    "",
    "Report findings for this file against the rule as specified.",
  ].join("\n");
}

function userPromptForCl(rule: Rule, wholeDiff: string, files: ChangedFile[]): string {
  const summary = files.map((f) => `- ${f.status} ${f.path}`).join("\n");
  return [
    `# Rule: ${rule.id} (CL-wide)`,
    "",
    rule.body,
    "",
    "## Changed files",
    summary,
    "",
    "## CL diff",
    "```diff",
    wholeDiff.trim() || "(empty)",
    "```",
    "",
    "Report CL-wide findings against the rule. Use line=null.",
  ].join("\n");
}

function extractJson(text: string): RawFinding[] | undefined {
  const trimmed = text.trim();
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first === -1 || last === -1 || last < first) return undefined;
  const slice = trimmed.slice(first, last + 1);
  try {
    const obj = JSON.parse(slice) as { violations?: unknown };
    if (!obj || !Array.isArray(obj.violations)) return undefined;
    const out: RawFinding[] = [];
    for (const v of obj.violations) {
      if (!v || typeof v !== "object") continue;
      const r = v as Record<string, unknown>;
      out.push({
        line: typeof r.line === "number" ? r.line : null,
        snippet: typeof r.snippet === "string" ? r.snippet : undefined,
        why: typeof r.why === "string" ? r.why : "",
      });
    }
    return out;
  } catch {
    return undefined;
  }
}

export interface RunOptions {
  modelRuntime: ModelRuntime;
  modelId: { provider: string; id: string };
  thinkingLevel?: "off" | "low" | "medium" | "high";
}

// One sub-agent per (rule, file) or (rule, CL). Isolated context, so each
// result is independent and token accounting is per-check.
export async function runRuleOnFile(
  rule: Rule,
  file: ChangedFile,
  opts: RunOptions,
): Promise<RunResult> {
  return runWithPrompt(rule, userPromptForFile(rule, file), opts);
}

export async function runRuleOnCl(
  rule: Rule,
  wholeDiff: string,
  files: ChangedFile[],
  opts: RunOptions,
): Promise<RunResult> {
  return runWithPrompt(rule, userPromptForCl(rule, wholeDiff, files), opts);
}

async function runWithPrompt(rule: Rule, userPrompt: string, opts: RunOptions): Promise<RunResult> {
  const model = opts.modelRuntime.getModel(opts.modelId.provider, opts.modelId.id);
  if (!model) {
    throw new Error(
      `model ${opts.modelId.provider}/${opts.modelId.id} not available; try --list-models`,
    );
  }
  const emptyStats: SessionStatsLite = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const { session } = await createAgentSession({
    model,
    thinkingLevel: opts.thinkingLevel ?? "off",
    modelRuntime: opts.modelRuntime,
    systemPrompt: SYSTEM_PREAMBLE,
    // Disable discovery; keep the context minimal and reproducible.
    skills: [],
    extensions: [],
    contextFiles: [],
    tools: [],
  } as Parameters<typeof createAgentSession>[0]);

  let rawText = "";
  try {
    session.subscribe((event: { type: string; assistantMessageEvent?: { type: string; delta?: string } }) => {
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent?.type === "text_delta" &&
        typeof event.assistantMessageEvent.delta === "string"
      ) {
        rawText += event.assistantMessageEvent.delta;
      }
    });
    await session.prompt(userPrompt);
    const stats = sessionStats(session) ?? emptyStats;
    const findings = extractJson(rawText);
    if (!findings) {
      return { findings: [], stats, rawText, error: "non-json reply" };
    }
    return { findings, stats, rawText };
  } finally {
    session.dispose();
  }
}

type SessionLike = {
  getStats?: () => { tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }; cost: number };
  state?: { tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number }; cost?: number };
};

function sessionStats(session: unknown): SessionStatsLite | undefined {
  const s = session as SessionLike;
  const maybe = s.getStats?.();
  if (maybe && maybe.tokens) {
    return {
      input: maybe.tokens.input,
      output: maybe.tokens.output,
      cacheRead: maybe.tokens.cacheRead,
      cacheWrite: maybe.tokens.cacheWrite,
      cost: maybe.cost ?? 0,
    };
  }
  const st = s.state;
  if (st && st.tokens) {
    return {
      input: st.tokens.input,
      output: st.tokens.output,
      cacheRead: st.tokens.cacheRead,
      cacheWrite: st.tokens.cacheWrite,
      cost: st.cost ?? 0,
    };
  }
  return undefined;
}
