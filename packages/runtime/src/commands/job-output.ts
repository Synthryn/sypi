import { stripVTControlCharacters } from "node:util";
import { redactStructured } from "../redaction/structured.ts";

/** A job's output retained within a byte window; offsets count every byte ever written. */
export class OutputWindow {
  readonly #limit: number;
  #chunks: Buffer[] = [];
  #held = 0;
  #written = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  get written(): number {
    return this.#written;
  }

  /** Offset of the first retained byte. */
  get start(): number {
    return this.#written - this.#held;
  }

  append(chunk: Buffer): void {
    this.#written += chunk.length;
    this.#chunks.push(Buffer.from(chunk));
    this.#held += chunk.length;
    while (this.#held > this.#limit && this.#chunks.length > 0) {
      const first = this.#chunks[0] as Buffer;
      const excess = this.#held - this.#limit;
      if (first.length <= excess) {
        this.#chunks.shift();
        this.#held -= first.length;
      } else {
        this.#chunks[0] = first.subarray(excess);
        this.#held -= excess;
      }
    }
  }

  /** Up to `limit` retained bytes from `offset` (raised to the window's start). */
  read(offset: number, limit: number): { readonly from: number; readonly bytes: Buffer } {
    const from = Math.min(Math.max(offset, this.start), this.#written);
    const to = Math.min(this.#written, from + limit);
    const parts: Buffer[] = [];
    let position = this.start;
    for (const chunk of this.#chunks) {
      const end = position + chunk.length;
      if (end > from && position < to)
        parts.push(
          chunk.subarray(Math.max(from, position) - position, Math.min(to, end) - position),
        );
      position = end;
    }
    return { from, bytes: Buffer.concat(parts) };
  }

  tail(limit: number): Buffer {
    return this.read(Math.max(0, this.#written - limit), limit).bytes;
  }
}

export type JobStream = "stdout" | "stderr";
export const EMPTY_WINDOW = new OutputWindow(0);

/** Decodes a slice cut at arbitrary offsets: characters split by a cut edge are dropped. */
export function decode(bytes: Buffer, atStart: boolean, atEnd: boolean): string {
  let text = bytes.toString("utf8");
  if (!atStart) text = text.replace(/^\uFFFD+/u, "");
  if (!atEnd) text = text.replace(/\uFFFD+$/u, "");
  return text;
}

/** Output fit to show: secrets masked, terminal escape sequences dropped, other control characters written out. */
export function safe(text: string): string {
  const plain = redactStructured(stripVTControlCharacters(text).replace(/\r\n?/gu, "\n")).value;
  let shown = "";
  for (const character of plain) {
    const code = character.codePointAt(0) ?? 0;
    shown +=
      (code < 0x20 && code !== 0x0a && code !== 0x09) || code === 0x7f
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : character;
  }
  return shown;
}
