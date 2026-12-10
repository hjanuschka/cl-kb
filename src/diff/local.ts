import { spawn } from "node:child_process";
import { parseUnifiedDiff } from "./parse.js";
import type { CLContext, ChangedFile } from "./types.js";

export type LocalMode =
  | { kind: "upstream" }
  | { kind: "staged" }
  | { kind: "worktree" }
  | { kind: "range"; range: string };

function run(cmd: string, args: string[], opts?: { cwd?: string; stdin?: string }): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts?.cwd, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ stdout: out, stderr: err, code: code ?? 0 }));
    if (opts?.stdin) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

async function git(args: string[], cwd: string): Promise<string> {
  const r = await run("git", args, { cwd });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

function diffArgs(mode: LocalMode): string[] {
  switch (mode.kind) {
    case "upstream": return ["diff", "@{upstream}..."];
    case "staged":   return ["diff", "--cached"];
    case "worktree": return ["diff"];
    case "range":    return ["diff", mode.range];
  }
}

export async function collectLocalDiff(cwd: string, mode: LocalMode): Promise<CLContext> {
  const diff = await git(diffArgs(mode), cwd);
  const patches = parseUnifiedDiff(diff);
  const files: ChangedFile[] = [];
  for (const p of patches) {
    let newContent = "";
    if (p.status !== "D") {
      try {
        if (mode.kind === "staged") {
          newContent = await git(["show", `:${p.path}`], cwd);
        } else {
          // worktree / upstream / range: compare against the current index/tree.
          newContent = await git(["show", `HEAD:${p.path}`], cwd).catch(() => "");
          // Prefer the working-tree content when it exists; it is what the user
          // is about to upload.
          const wt = await run("cat", [p.path], { cwd }).catch(() => undefined);
          if (wt && wt.code === 0) newContent = wt.stdout;
        }
      } catch {
        newContent = "";
      }
    }
    files.push({ path: p.path, status: p.status, hunks: p.hunks, newContent });
  }
  const label =
    mode.kind === "range" ? `local:${mode.range}` :
    mode.kind === "staged" ? "local:staged" :
    mode.kind === "worktree" ? "local:worktree" :
    "local:@{upstream}...";
  return { label, files, wholeDiff: diff, kind: "local" };
}
