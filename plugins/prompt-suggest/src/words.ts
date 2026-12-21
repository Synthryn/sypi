import { Redactor } from "@synthryn/sypi/sdk/redaction";

const WORD = /[\p{L}_][\p{L}\p{N}_-]*/gu;
const MIN_WORD = 4;
const MAX_WORD = 40;
/** The published vocabulary stays well inside one host frame. */
const PUBLISH_CHARS = 20_000;
const redactor = new Redactor();

interface Entry {
  count: number;
  seen: number;
}

/** True when the text holds a secret the redactor would hide, or already had one hidden by the host. */
export const holdsSecret = (text: string): boolean =>
  text.includes("[redacted") || redactor.text("log", text) !== text;

/**
 * The words of the person's own submitted prompts, ranked by how often and how lately they were
 * used. Bounded: past `max` words the rarest, oldest ones are forgotten. Nothing here calls a model.
 */
export class Words {
  private readonly entries = new Map<string, Entry>();
  private tick = 0;
  constructor(private max: number) {}

  /** Learns the words of one prompt; a prompt holding a secret teaches nothing. Returns whether the index changed. */
  learn(text: string): boolean {
    if (holdsSecret(text)) return false;
    const found = (text.match(WORD) ?? []).filter(
      (word) => word.length >= MIN_WORD && word.length <= MAX_WORD,
    );
    if (found.length === 0) return false;
    this.tick += 1;
    for (const word of found) {
      const entry = this.entries.get(word);
      if (entry) {
        entry.count += 1;
        entry.seen = this.tick;
      } else this.entries.set(word, { count: 1, seen: this.tick });
    }
    this.trim();
    return true;
  }

  /** Applies a new bound at once. */
  limit(max: number): boolean {
    if (max === this.max) return false;
    this.max = max;
    return this.trim();
  }

  private trim(): boolean {
    const excess = this.entries.size - this.max;
    if (excess <= 0) return false;
    const weakest = [...this.entries].toSorted(
      ([, a], [, b]) => a.count - b.count || a.seen - b.seen,
    );
    for (const [word] of weakest.slice(0, excess)) this.entries.delete(word);
    return true;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Best first: most used, then most recent. */
  ranked(): string[] {
    return [...this.entries]
      .toSorted(([, a], [, b]) => b.count - a.count || b.seen - a.seen)
      .map(([word]) => word);
  }

  /** The vocabulary as one line of space-separated words, best first, cut to fit one publication. */
  published(): string {
    let out = "";
    for (const word of this.ranked()) {
      if (out.length + word.length + 1 > PUBLISH_CHARS) break;
      out += out === "" ? word : ` ${word}`;
    }
    return out;
  }

  toJSON(): { v: 1; tick: number; words: [string, number, number][] } {
    return {
      v: 1,
      tick: this.tick,
      words: [...this.entries].map(([word, e]) => [word, e.count, e.seen]),
    };
  }

  /** The index saved by `toJSON`; anything malformed is ignored word by word. */
  static from(value: unknown, max: number): Words {
    const index = new Words(max);
    const record =
      value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
    const words = Array.isArray(record["words"]) ? record["words"] : [];
    for (const item of words) {
      if (!Array.isArray(item)) continue;
      const [word, count, seen] = item as unknown[];
      if (
        typeof word === "string" &&
        word.length >= MIN_WORD &&
        word.length <= MAX_WORD &&
        Number.isSafeInteger(count) &&
        Number.isSafeInteger(seen)
      )
        index.entries.set(word, { count: count as number, seen: seen as number });
    }
    const tick = record["tick"];
    index.tick = Number.isSafeInteger(tick) ? (tick as number) : 0;
    index.trim();
    return index;
  }
}
