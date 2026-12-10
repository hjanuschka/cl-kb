export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  patch: string;
}

export interface FilePatch {
  path: string;
  status: "A" | "M" | "D" | "R";
  hunks: Hunk[];
}

const FILE_HDR = /^diff --git a\/(.+?) b\/(.+?)$/;
const HUNK_HDR = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

// Parse `git diff` unified output into per-file hunks. New/deleted/renamed
// are detected from the inline header lines Git emits.
export function parseUnifiedDiff(diff: string): FilePatch[] {
  const lines = diff.split("\n");
  const files: FilePatch[] = [];
  let cur: FilePatch | undefined;
  let hunk: Hunk | undefined;

  const flushHunk = () => {
    if (cur && hunk) cur.hunks.push(hunk);
    hunk = undefined;
  };
  const flushFile = () => {
    flushHunk();
    if (cur) files.push(cur);
    cur = undefined;
  };

  for (const line of lines) {
    const fm = line.match(FILE_HDR);
    if (fm) {
      flushFile();
      cur = { path: fm[2], status: "M", hunks: [] };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("new file mode")) cur.status = "A";
    else if (line.startsWith("deleted file mode")) cur.status = "D";
    else if (line.startsWith("rename from ") || line.startsWith("rename to ")) cur.status = "R";
    const hm = line.match(HUNK_HDR);
    if (hm) {
      flushHunk();
      hunk = {
        oldStart: Number(hm[1]),
        oldLines: hm[2] ? Number(hm[2]) : 1,
        newStart: Number(hm[3]),
        newLines: hm[4] ? Number(hm[4]) : 1,
        patch: line + "\n",
      };
      continue;
    }
    if (hunk) hunk.patch += line + "\n";
  }
  flushFile();
  return files;
}
