import { c, padEndVis, truncateVis, visibleLength, termWidth } from "./colors.js";

export interface Column {
  header: string;
  key: string;
  width?: number;    // fixed, else divides remainder
  align?: "left" | "right";
  color?: (s: string) => string;
}

// Pretty section header with a tinted box-drawing underline.
// Looks like:
//   \u25B8 title ------------------------------------
export function section(title: string): string {
  const w = Math.max(10, termWidth() - visibleLength(title) - 4);
  return c.cyan("\u25B8 ") + c.bold(title) + " " + c.gray("\u2500".repeat(w));
}

// Minimal panel around a block of lines.
export function panel(title: string, lines: string[]): string {
  const w = Math.min(termWidth() - 2, 100);
  const top    = "\u256D\u2500 " + c.bold(title) + " " + c.gray("\u2500".repeat(Math.max(0, w - 4 - visibleLength(title))))  + "\u256E";
  const bot    = "\u2570" + c.gray("\u2500".repeat(w)) + "\u256F";
  const inner = lines.map((l) => "\u2502 " + padEndVis(l, w - 2) + " \u2502");
  return [c.gray(top), ...inner.map((l) => c.gray("\u2502") + l.slice(1, -1) + c.gray("\u2502")), c.gray(bot)].join("\n");
}

export function kv(key: string, value: string): string {
  return c.gray(key.padEnd(10)) + value;
}

export function table<T extends Record<string, string>>(cols: Column[], rows: T[]): string {
  if (rows.length === 0) return c.dim("  (empty)");
  const totalWidth = termWidth() - 2;
  const fixed = cols.filter((c) => c.width).reduce((s, c) => s + (c.width || 0), 0);
  const flexCount = cols.filter((c) => !c.width).length;
  const flexW = Math.max(10, Math.floor((totalWidth - fixed - cols.length * 2) / Math.max(1, flexCount)));
  const widths = cols.map((col) => col.width ?? flexW);

  const header = cols
    .map((col, i) => c.bold(c.gray(padEndVis(col.header, widths[i]))))
    .join("  ");
  const sep = cols
    .map((_, i) => c.gray("\u2500".repeat(widths[i])))
    .join("  ");

  const body = rows.map((row) =>
    cols
      .map((col, i) => {
        const raw = row[col.key] ?? "";
        const trunc = truncateVis(raw, widths[i]);
        const colored = col.color ? col.color(trunc) : trunc;
        if (col.align === "right") {
          const pad = widths[i] - visibleLength(colored);
          return (pad > 0 ? " ".repeat(pad) : "") + colored;
        }
        return padEndVis(colored, widths[i]);
      })
      .join("  "),
  );
  return [header, sep, ...body].join("\n");
}
