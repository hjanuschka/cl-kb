import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CLContext, ChangedFile } from "./types.js";
import type { Hunk } from "./parse.js";

// Gerrit prepends `)]}'` to JSON responses to defeat JSON hijacking.
function stripXssi(s: string): string {
  return s.startsWith(")]}'") ? s.replace(/^\)\]\}'\s*\n?/, "") : s;
}

interface GitCookie {
  host: string;
  path: string;
  value: string;
}

function loadGitCookies(): GitCookie[] {
  const p = path.join(os.homedir(), ".gitcookies");
  if (!fs.existsSync(p)) return [];
  const out: GitCookie[] = [];
  for (const line of fs.readFileSync(p, "utf8").split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const parts = line.split("\t");
    if (parts.length < 7) continue;
    out.push({ host: parts[0], path: parts[2], value: `${parts[5]}=${parts[6]}` });
  }
  return out;
}

function cookieFor(host: string): string | undefined {
  const cookies = loadGitCookies();
  const match = cookies.find((c) =>
    host === c.host ||
    (c.host.startsWith(".") && host.endsWith(c.host)) ||
    host.endsWith(c.host.replace(/^\./, "")),
  );
  return match?.value;
}

export type Auth = "none" | "gitcookies" | "bearer";

interface FetchOpts {
  host: string;
  auth: Auth;
  bearer?: string;
}

async function httpGet(url: string, opts: FetchOpts): Promise<string> {
  const headers: Record<string, string> = { "user-agent": "cl-agent-kb" };
  if (opts.auth === "gitcookies") {
    const c = cookieFor(new URL(url).hostname);
    if (c) headers["cookie"] = c;
  } else if (opts.auth === "bearer" && opts.bearer) {
    headers["authorization"] = `Bearer ${opts.bearer}`;
  }
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error(`GET ${url} -> ${r.status} ${r.statusText}`);
  return await r.text();
}

async function restJson<T>(path: string, opts: FetchOpts): Promise<T> {
  const prefix = opts.auth === "gitcookies" ? "/a" : "";
  const url = `https://${opts.host}${prefix}${path}`;
  const text = await httpGet(url, opts);
  return JSON.parse(stripXssi(text)) as T;
}

interface GerritRevision {
  _number: number;
  ref?: string;
}
interface GerritChange {
  id: string;
  project: string;
  current_revision: string;
  revisions: Record<string, GerritRevision>;
}

export async function resolveChange(num: number, opts: FetchOpts): Promise<GerritChange> {
  return await restJson<GerritChange>(
    `/changes/${num}?o=ALL_REVISIONS&o=CURRENT_REVISION`,
    opts,
  );
}

function revisionShaForPs(change: GerritChange, ps: number | "latest"): string {
  if (ps === "latest") return change.current_revision;
  for (const [sha, rev] of Object.entries(change.revisions)) {
    if (rev._number === ps) return sha;
  }
  throw new Error(`patchset ${ps} not found on change ${change.id}`);
}

interface GerritFileInfo {
  status?: "A" | "D" | "R" | "C" | "W";
  binary?: boolean;
}

async function listFiles(num: number, rev: string, base: string | undefined, opts: FetchOpts): Promise<Record<string, GerritFileInfo>> {
  const qs = base ? `?base=${base}` : "";
  return await restJson<Record<string, GerritFileInfo>>(
    `/changes/${num}/revisions/${rev}/files/${qs}`,
    opts,
  );
}

async function fileContent(num: number, rev: string, filePath: string, opts: FetchOpts): Promise<string> {
  const prefix = opts.auth === "gitcookies" ? "/a" : "";
  const url = `https://${opts.host}${prefix}/changes/${num}/revisions/${rev}/files/${encodeURIComponent(filePath)}/content`;
  const b64 = await httpGet(url, opts);
  return Buffer.from(b64, "base64").toString("utf8");
}

interface GerritDiffContent {
  a?: string[];
  b?: string[];
  ab?: string[];
}
interface GerritDiff {
  content: GerritDiffContent[];
  change_type?: string;
}

async function fileDiff(num: number, rev: string, base: string | undefined, filePath: string, opts: FetchOpts): Promise<GerritDiff> {
  const qs = base ? `?base=${base}` : "";
  return await restJson<GerritDiff>(
    `/changes/${num}/revisions/${rev}/files/${encodeURIComponent(filePath)}/diff${qs}`,
    opts,
  );
}

// Render Gerrit's structured diff into unified-diff text + one hunk per
// non-ab block, so the rest of the pipeline is identical to local git.
function renderUnified(filePath: string, diff: GerritDiff): { text: string; hunks: Hunk[] } {
  const lines: string[] = [];
  lines.push(`diff --git a/${filePath} b/${filePath}`);
  if (diff.change_type === "ADDED") lines.push("new file mode 100644");
  if (diff.change_type === "DELETED") lines.push("deleted file mode 100644");
  lines.push(`--- a/${filePath}`);
  lines.push(`+++ b/${filePath}`);
  let oldLine = 1, newLine = 1;
  const hunks: Hunk[] = [];
  let cur: { oldStart: number; newStart: number; before: number; after: number; body: string[] } | undefined;
  const flush = () => {
    if (!cur) return;
    const header = `@@ -${cur.oldStart},${cur.before} +${cur.newStart},${cur.after} @@`;
    const patch = header + "\n" + cur.body.join("\n") + "\n";
    hunks.push({
      oldStart: cur.oldStart,
      oldLines: cur.before,
      newStart: cur.newStart,
      newLines: cur.after,
      patch,
    });
    lines.push(header);
    lines.push(...cur.body);
    cur = undefined;
  };
  for (const block of diff.content) {
    if (block.ab) {
      flush();
      oldLine += block.ab.length;
      newLine += block.ab.length;
      continue;
    }
    if (!cur) cur = { oldStart: oldLine, newStart: newLine, before: 0, after: 0, body: [] };
    if (block.a) {
      for (const l of block.a) {
        cur.body.push("-" + l);
        cur.before++;
        oldLine++;
      }
    }
    if (block.b) {
      for (const l of block.b) {
        cur.body.push("+" + l);
        cur.after++;
        newLine++;
      }
    }
  }
  flush();
  return { text: lines.join("\n") + "\n", hunks };
}

export interface CollectClOpts {
  num: number;
  from?: number;
  to?: number | "latest";
  host: string;
  auth: Auth;
  bearer?: string;
}

export async function collectClDiff(opts: CollectClOpts): Promise<CLContext> {
  const fetchOpts: FetchOpts = { host: opts.host, auth: opts.auth, bearer: opts.bearer };
  const change = await resolveChange(opts.num, fetchOpts);
  const toSha = revisionShaForPs(change, opts.to ?? "latest");
  const toPs = change.revisions[toSha]._number;
  const fromSha = opts.from !== undefined ? revisionShaForPs(change, opts.from) : undefined;
  const fromPs = opts.from !== undefined ? opts.from : 0; // 0 = parent
  const basePs = fromSha ? String(fromPs) : undefined;

  const list = await listFiles(opts.num, toSha, basePs, fetchOpts);
  const files: ChangedFile[] = [];
  const diffChunks: string[] = [];
  for (const [filePath, info] of Object.entries(list)) {
    if (filePath === "/COMMIT_MSG") continue;
    if (info.binary) continue;
    const status: ChangedFile["status"] =
      info.status === "A" ? "A" :
      info.status === "D" ? "D" :
      info.status === "R" ? "R" : "M";
    const content = status === "D" ? "" : await fileContent(opts.num, toSha, filePath, fetchOpts);
    const diff = await fileDiff(opts.num, toSha, basePs, filePath, fetchOpts);
    const rendered = renderUnified(filePath, diff);
    diffChunks.push(rendered.text);
    files.push({ path: filePath, status, hunks: rendered.hunks, newContent: content });
  }
  return {
    label: `cl:${opts.num} ps${fromPs}..ps${toPs}`,
    kind: "cl",
    files,
    wholeDiff: diffChunks.join("\n"),
    cl: { num: opts.num, from: `ps${fromPs}`, to: `ps${toPs}`, host: opts.host },
  };
}
