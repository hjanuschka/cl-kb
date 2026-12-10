import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { createHash } from "node:crypto";

// Fetch agents/knowledge_base/ from gitiles at a given ref, cache the tree
// under ~/.cache/cl-agent-kb/kb/<resolved-sha>/, and return its path.
// Gitiles exposes raw files with `?format=TEXT` returning base64, and
// JSON directory listings with `?format=JSON` (which also prefix `)]}'`).

const GITILES_BASE =
  "https://chromium.googlesource.com/chromium/src/+";

function cacheRoot(): string {
  return path.join(os.homedir(), ".cache", "cl-agent-kb", "kb");
}

function stripXssi(s: string): string {
  return s.startsWith(")]}'") ? s.replace(/^\)\]\}'\s*\n?/, "") : s;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Gitiles returns 429 under even moderate load. Retry with exponential
// backoff and jitter; honor Retry-After when present.
async function fetchWithRetry(url: string, maxAttempts = 6): Promise<Response> {
  let delay = 400;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const r = await fetch(url);
    if (r.ok) return r;
    if (r.status === 429 || r.status >= 500) {
      const retryAfter = Number(r.headers.get("retry-after") ?? "");
      const wait = (Number.isFinite(retryAfter) && retryAfter > 0)
        ? retryAfter * 1000
        : delay + Math.floor(Math.random() * delay);
      await sleep(wait);
      delay = Math.min(delay * 2, 8000);
      continue;
    }
    throw new Error(`gitiles ${url}: ${r.status}`);
  }
  throw new Error(`gitiles ${url}: exhausted retries`);
}

async function gitilesJson<T>(suburl: string): Promise<T> {
  const r = await fetchWithRetry(`${GITILES_BASE}/${suburl}?format=JSON`);
  return JSON.parse(stripXssi(await r.text())) as T;
}

async function gitilesText(suburl: string): Promise<string> {
  const r = await fetchWithRetry(`${GITILES_BASE}/${suburl}?format=TEXT`);
  const b64 = await r.text();
  return Buffer.from(b64, "base64").toString("utf8");
}

interface TreeEntry {
  mode: string;
  type: "blob" | "tree" | "commit";
  id: string;
  name: string;
}
interface TreeListing {
  id: string;
  entries: TreeEntry[];
}

async function fetchTree(ref: string, subpath: string, outDir: string): Promise<void> {
  const listing = await gitilesJson<TreeListing>(`${ref}/${subpath}`);
  await fs.mkdir(outDir, { recursive: true });
  for (const e of listing.entries) {
    const child = path.join(outDir, e.name);
    const childSub = `${subpath}/${e.name}`;
    if (e.type === "tree") {
      await fetchTree(ref, childSub, child);
    } else if (e.type === "blob") {
      const text = await gitilesText(`${ref}/${childSub}`);
      await fs.writeFile(child, text);
    }
  }
}

interface CommitInfo {
  commit: string;
}

async function resolveRef(ref: string): Promise<string> {
  // Gitiles exposes /+/<ref>?format=JSON on a commit returning { commit: sha, ... }.
  // For a ref like refs/heads/main this resolves to the branch tip.
  const info = await gitilesJson<CommitInfo>(ref);
  return info.commit;
}

export async function fetchKb(ref: string = "refs/heads/main"): Promise<string> {
  const sha = await resolveRef(ref);
  const dest = path.join(cacheRoot(), sha, "agents", "knowledge_base");
  const marker = path.join(dest, ".done");
  try {
    await fs.access(marker);
    return path.dirname(path.dirname(dest)) === cacheRoot()
      ? path.join(cacheRoot(), sha, "agents", "knowledge_base")
      : dest;
  } catch {
    // not yet downloaded
  }
  await fs.mkdir(dest, { recursive: true });
  await fetchTree(sha, "agents/knowledge_base", dest);
  await fs.writeFile(marker, sha + "\n");
  return dest;
}

export function kbCacheHint(): string {
  return cacheRoot();
}

export function hashRef(ref: string): string {
  return createHash("sha256").update(ref).digest("hex").slice(0, 12);
}
