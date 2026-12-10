import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { RawFinding, SessionStatsLite } from "./run/session.js";
import type { Severity } from "./kb/load.js";

export type EntryStatus = "done" | "error" | "skipped";

export interface StateEntry {
  rule_id: string;
  rule_sha: string;
  file: string; // "" for CL-wide
  file_sha: string;
  status: EntryStatus;
  severity: Severity;
  findings: Array<RawFinding & { severity: Severity }>;
  stats: SessionStatsLite;
  error?: string;
}

export interface StateFile {
  version: 1;
  target: { kind: "cl"; num: number; from: string; to: string } | { kind: "local"; label: string };
  model: string;
  started_at: string;
  finished_at: string | null;
  entries: Record<string, StateEntry>;
}

export interface StateLocation {
  dir: string;
  file: string;              // active file path
  snapshotFor(to: string): string;  // "cl-<n>-ps<N>.json" or local snapshot path
}

export function fileSha(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function entryKey(ruleId: string, filePath: string): string {
  return createHash("sha256").update(`${ruleId}\0${filePath}`).digest("hex");
}

function cacheRoot(): string {
  return path.join(os.homedir(), ".cache", "cl-agent-kb", "state");
}

export function stateLocationForCl(gitRoot: string | undefined, cl: number): StateLocation {
  const dir = gitRoot ? path.join(gitRoot, ".git", "cl-agent-kb") : cacheRoot();
  return {
    dir,
    file: path.join(dir, `cl-${cl}.json`),
    snapshotFor: (to) => path.join(dir, `cl-${cl}-${to}.json`),
  };
}

export function stateLocationForLocal(gitRoot: string, branch: string): StateLocation {
  const dir = path.join(gitRoot, ".git", "cl-agent-kb");
  const safeBranch = branch.replace(/[^A-Za-z0-9._-]/g, "_");
  return {
    dir,
    file: path.join(dir, `local-${safeBranch}.json`),
    snapshotFor: (to) => path.join(dir, `local-${safeBranch}-${to}.json`),
  };
}

export async function loadState(p: string): Promise<StateFile | undefined> {
  try {
    const raw = await fsp.readFile(p, "utf8");
    const obj = JSON.parse(raw) as StateFile;
    if (obj.version !== 1) return undefined;
    return obj;
  } catch {
    return undefined;
  }
}

export async function saveState(p: string, s: StateFile): Promise<void> {
  await fsp.mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(s, null, 2));
  await fsp.rename(tmp, p);
}

export function newState(target: StateFile["target"], model: string): StateFile {
  return {
    version: 1,
    target,
    model,
    started_at: new Date().toISOString(),
    finished_at: null,
    entries: {},
  };
}

export async function snapshotState(loc: StateLocation, to: string): Promise<void> {
  const dest = loc.snapshotFor(to);
  if (!fs.existsSync(loc.file)) return;
  await fsp.copyFile(loc.file, dest);
}
