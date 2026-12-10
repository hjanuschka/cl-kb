import { c, supportsTTY, supportsUnicode, termWidth, visibleLength } from "./colors.js";

const FRAMES = supportsUnicode()
  ? ["\u280B", "\u2819", "\u2839", "\u2838", "\u283C", "\u2834", "\u2826", "\u2827", "\u2807", "\u280F"]
  : ["|", "/", "-", "\\"];

export class Spinner {
  private timer?: NodeJS.Timeout;
  private frame = 0;
  private label = "";
  private sub = "";
  private lastLines = 0;
  private active = false;
  private readonly enabled = supportsTTY() && !process.env.CI;

  start(label: string): void {
    this.label = label;
    this.active = true;
    if (!this.enabled) {
      process.stderr.write(label + "\n");
      return;
    }
    this.render();
    this.timer = setInterval(() => this.render(), 80);
    if (typeof this.timer.unref === "function") this.timer.unref();
  }

  update(label: string, sub = ""): void {
    this.label = label;
    this.sub = sub;
    if (this.enabled && this.active) this.render();
  }

  stop(finalLine?: string): void {
    if (!this.active) return;
    this.active = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (!this.enabled) {
      if (finalLine) process.stderr.write(finalLine + "\n");
      return;
    }
    this.clear();
    if (finalLine) process.stderr.write(finalLine + "\n");
  }

  private render(): void {
    this.clear();
    const dot = c.cyan(FRAMES[this.frame = (this.frame + 1) % FRAMES.length]);
    const line1 = `${dot} ${this.label}`;
    const lines = [line1];
    if (this.sub) lines.push("  " + c.dim(this.sub));
    const w = termWidth();
    for (const l of lines) {
      const out = visibleLength(l) > w ? l.slice(0, w) : l;
      process.stderr.write(out + "\n");
    }
    this.lastLines = lines.length;
  }

  private clear(): void {
    if (this.lastLines === 0) return;
    for (let i = 0; i < this.lastLines; i++) {
      process.stderr.write("\x1b[1A\x1b[2K");
    }
    this.lastLines = 0;
  }
}

export function progressBar(done: number, total: number, width = 24): string {
  if (total <= 0) return "";
  const frac = Math.min(1, done / total);
  const full = Math.floor(frac * width);
  const empty = width - full;
  const bar = c.cyan("\u2588".repeat(full)) + c.gray("\u2591".repeat(empty));
  const pct = String(Math.floor(frac * 100)).padStart(3) + "%";
  return `${bar} ${pct}  ${done}/${total}`;
}
