import { stripVTControlCharacters } from "node:util";
import { redactJoined, redactStructured } from "../redaction/structured.ts";

/** The session's own redactor; the structural pass runs beside it whatever it does. */
export type RedactOutput = (text: string) => string;

/** How far a cut is moved to reach a line boundary, so a pattern sees the whole secret. */
const CONTEXT_BYTES = 64 * 1024;
const PRIVATE_KEY_MARK = /-----(BEGIN|END) [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/gu;

const lineEnd = (text: string, before = text.length): number =>
  Math.max(text.lastIndexOf("\n", before - 1), text.lastIndexOf("\r", before - 1)) + 1;

/** Where a private key that `text` leaves open begins; `text.length` when it leaves none. */
export function openKeyAt(text: string): number {
  const last = [...text.matchAll(PRIVATE_KEY_MARK)].at(-1);
  return last?.[1] === "BEGIN" ? last.index : text.length;
}

/**
 * How much of a stream that is still being written can be redacted and shown: whole lines, and
 * nothing of a private key that has not ended.
 */
export function completeLength(text: string): number {
  const length = Math.min(lineEnd(text), openKeyAt(text));
  // shortcut: a line or key longer than the context is shown in pieces.
  return text.length - length > CONTEXT_BYTES ? text.length : length;
}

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

  /**
   * About `limit` retained bytes from `offset`, cut at line boundaries: a secret sits on one line, and
   * a cut inside it would show the halves unmasked. A range that begins inside a private key starts at
   * the key's first line. `growing`: more may follow, so an unfinished last line is held back.
   */
  page(
    offset: number,
    limit: number,
    growing: boolean,
  ): { readonly from: number; readonly to: number; readonly bytes: Buffer } {
    const at = Math.min(Math.max(offset, this.start), this.#written);
    const back = Math.max(this.start, at - CONTEXT_BYTES);
    // latin1 keeps one character per byte, so indexes are offsets.
    const before = this.read(back, at - back).bytes.toString("latin1");
    const line = lineEnd(before);
    const from =
      back + Math.min(line > 0 || back === this.start ? line : before.length, openKeyAt(before));
    const want = Math.min(this.#written, at + limit);
    const ahead = this.read(at, want - at + CONTEXT_BYTES).bytes.toString("latin1");
    let to = want;
    if (want < this.#written || growing) {
      const inside = lineEnd(ahead, want - at);
      const after = ahead.slice(want - at).search(/[\r\n]/u);
      if (inside > 0) to = at + inside;
      else if (after >= 0) to = want + after + 1;
      else if (at + ahead.length === this.#written && ahead.length <= CONTEXT_BYTES)
        to = growing ? at : this.#written;
    }
    return { from, to, bytes: this.read(from, to - from).bytes };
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
export function safe(text: string, redact?: RedactOutput): string {
  const printed = stripVTControlCharacters(text).replace(/\r\n?/gu, "\n");
  const plain = redactStructured(redact ? redactJoined(printed, redact) : printed).value;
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
