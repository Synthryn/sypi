const MAX_WORDS = 300;
const MIN_PREFIX = 3;
/** The published vocabulary stays well inside one host frame. */
const PUBLISH_CHARS = 20_000;
const MAX_KNOWN = 1000;

/** Code, links and paths are not prose: they would be flagged as typos. */
const NOT_PROSE = /```[\s\S]*?```|`[^`\n]*`|\S*(?:https?:\/\/|www\.|[/\\@#$_.]\w)\S*/gu;
/** A plain lowercase or Capitalised word; CamelCase, ACRONYMS and words with digits are left alone. */
const WORD = /(?<![\p{L}\p{N}'])\p{Lu}?\p{Ll}{2,29}(?![\p{L}\p{N}'])/gu;

/** The distinct plain words of a message, at most 300, in order of appearance. */
export function proseWords(text: string): string[] {
  return [...new Set(text.replace(NOT_PROSE, " ").match(WORD) ?? [])].slice(0, MAX_WORDS);
}

/** The line for the status segment: the first typos with their best correction. */
export function typoLine(typos: ReadonlyMap<string, string>): string {
  if (typos.size === 0) return "";
  const shown = [...typos].slice(0, 3).map(([typo, fix]) => (fix ? `${typo} → ${fix}` : typo));
  const more = typos.size > 3 ? ` +${typos.size - 3}` : "";
  return `Typo: ${shown.join(", ")}${more}`;
}

/**
 * Words the person spelt correctly (most used, then most recent, first) and the corrections of words
 * they misspelt. Held in memory for this run of the package only; bounded.
 */
export class Vocabulary {
  private readonly known = new Map<string, { count: number; seen: number }>();
  private readonly fixes = new Set<string>();
  private tick = 0;

  learn(correct: Iterable<string>, corrections: Iterable<string>): void {
    this.tick += 1;
    for (const word of correct) {
      const entry = this.known.get(word) ?? { count: 0, seen: 0 };
      entry.count += 1;
      entry.seen = this.tick;
      this.known.set(word, entry);
    }
    for (const word of corrections) this.fixes.add(word);
    if (this.known.size > MAX_KNOWN) {
      const weakest = [...this.known].toSorted(
        ([, a], [, b]) => a.count - b.count || a.seen - b.seen,
      );
      for (const [word] of weakest.slice(0, this.known.size - MAX_KNOWN)) this.known.delete(word);
    }
  }

  /** The `composer-words` text: shortest prefix, then words, best first; empty when there are none. */
  published(corrections: boolean, correct: boolean): string {
    const ranked = [...this.known]
      .toSorted(([, a], [, b]) => b.count - a.count || b.seen - a.seen)
      .map(([word]) => word);
    const words = [
      ...new Set([...(corrections ? this.fixes : []), ...(correct ? ranked : [])]),
    ].filter((word) => word.length > MIN_PREFIX);
    let out = "";
    for (const word of words) {
      if (out.length + word.length + 1 > PUBLISH_CHARS) break;
      out += ` ${word}`;
    }
    return out === "" ? "" : `${MIN_PREFIX}${out}`;
  }
}
