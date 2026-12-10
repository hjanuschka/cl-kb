import type { Severity } from "../kb/load.js";

export type DeltaStatus = "new" | "still-present" | "resolved" | "unchanged";

export interface ReportFinding {
  ruleId: string;
  severity: Severity;
  file: string;
  line: number | null;
  snippet?: string;
  why: string;
  deltaStatus?: DeltaStatus;
}

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

export interface PerRuleUsage {
  ruleId: string;
  input: number;
  output: number;
  cost: number;
  runs: number;
}

export interface RunReport {
  target: string;
  model: string;
  jobs: number;
  wallMs: number;
  summary: {
    rulesRun: number;
    clean: number;
    withFindings: number;
    errors: number;
    cached: number;
    files: number;
  };
  findings: ReportFinding[];
  delta?: {
    since: string;
    counts: { new: number; stillPresent: number; resolved: number; unchanged: number };
  };
  usage: UsageTotals;
  perRule?: PerRuleUsage[];
}
