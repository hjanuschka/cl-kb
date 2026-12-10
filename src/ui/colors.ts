const isTTY = () => process.stdout.isTTY && !process.env.NO_COLOR;

const codes = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  italic: "\x1b[3m",
  underline: "\x1b[4m",
  // 256-color palette, chosen to look good on both dark and light backgrounds.
  red: "\x1b[38;5;203m",
  green: "\x1b[38;5;120m",
  yellow: "\x1b[38;5;221m",
  blue: "\x1b[38;5;75m",
  magenta: "\x1b[38;5;177m",
  cyan: "\x1b[38;5;123m",
  gray: "\x1b[38;5;244m",
  white: "\x1b[38;5;255m",
  orange: "\x1b[38;5;215m",
  mint: "\x1b[38;5;121m",
  bgRed: "\x1b[48;5;160m",
  bgGreen: "\x1b[48;5;22m",
  bgBlue: "\x1b[48;5;24m",
  bgGray: "\x1b[48;5;236m",
};

type Code = keyof typeof codes;

export function paint(text: string, ...styles: Code[]): string {
  if (!isTTY()) return text;
  return styles.map((s) => codes[s]).join("") + text + codes.reset;
}

export const c = {
  bold: (s: string) => paint(s, "bold"),
  dim: (s: string) => paint(s, "dim"),
  red: (s: string) => paint(s, "red"),
  green: (s: string) => paint(s, "green"),
  yellow: (s: string) => paint(s, "yellow"),
  blue: (s: string) => paint(s, "blue"),
  magenta: (s: string) => paint(s, "magenta"),
  cyan: (s: string) => paint(s, "cyan"),
  gray: (s: string) => paint(s, "gray"),
  orange: (s: string) => paint(s, "orange"),
  mint: (s: string) => paint(s, "mint"),
  underline: (s: string) => paint(s, "underline"),
};

export function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

export function visibleLength(s: string): number {
  return stripAnsi(s).length;
}

export function padEndVis(s: string, width: number): string {
  const vl = visibleLength(s);
  if (vl >= width) return s;
  return s + " ".repeat(width - vl);
}

export function truncateVis(s: string, width: number): string {
  if (visibleLength(s) <= width) return s;
  const plain = stripAnsi(s);
  return plain.slice(0, Math.max(0, width - 1)) + "\u2026";
}

export function termWidth(): number {
  return process.stdout.columns && process.stdout.columns > 20
    ? process.stdout.columns
    : 100;
}

export function supportsUnicode(): boolean {
  return process.env.LANG?.toLowerCase().includes("utf") ?? true;
}

export function supportsTTY(): boolean {
  return !!isTTY();
}
