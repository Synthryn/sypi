import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

// The host caps a tool result at 24000 bytes; leave room for the envelope.
export const BUDGET = 21000;
export const OVERSIZE = "Result exceeds 24000 bytes; narrow the request";

export type Obj = Record<string, unknown>;
export const obj = (value: unknown): Obj | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : undefined;
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const str = (value: unknown): string => (typeof value === "string" ? value : "");
export const int = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) ? value : undefined;
export const size = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));
export const plural = (count: number, one: string, many = `${one}s`) =>
  `${String(count)} ${count === 1 ? one : many}`;

/** A file's text with its line starts, so offsets and zero-based lines convert both ways. */
export class Source {
  readonly rows: string[];
  private readonly starts = [0];
  constructor(readonly text: string) {
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
      this.starts.push(at + 1);
    this.rows = text.split("\n");
  }
  /** Zero-based line holding `offset`. */
  line(offset: number): number {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((this.starts[mid] ?? 0) <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  }
  offset(line: number, character: number): number {
    return Math.min((this.starts[line] ?? this.text.length) + character, this.text.length);
  }
  start(line: number): number {
    return this.starts[line] ?? this.text.length;
  }
  /** Offset just before the line's newline. */
  end(line: number): number {
    const next = this.starts[line + 1];
    return next === undefined ? this.text.length : next - 1;
  }
}

/** Workspace files read once per result; an unreadable file reads as empty. */
export class Workspace {
  private readonly cache = new Map<string, Source>();
  constructor(readonly root: string) {}
  path(file: string): string {
    return relative(this.root, file).split("\\").join("/");
  }
  source(file: string): Source {
    const full = resolve(this.root, file);
    let known = this.cache.get(full);
    if (!known) {
      let text = "";
      try {
        text = readFileSync(full, "utf8");
      } catch {
        // A file the server named but that is gone reads as empty; the card still shows its place.
      }
      known = new Source(text);
      this.cache.set(full, known);
    }
    return known;
  }
}
