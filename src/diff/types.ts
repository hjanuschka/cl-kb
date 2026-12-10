import type { Hunk } from "./parse.js";

export interface ChangedFile {
  path: string;
  status: "A" | "M" | "D" | "R";
  hunks: Hunk[];
  newContent: string;
}

export interface CLContext {
  label: string;
  kind: "local" | "cl";
  files: ChangedFile[];
  wholeDiff: string;
  cl?: { num: number; from: string; to: string; host: string };
}
