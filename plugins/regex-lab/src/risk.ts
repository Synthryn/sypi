import type { Token } from "./explain.ts";

export interface Risk {
  readonly level: "high" | "medium";
  readonly message: string;
  /** Offset in the pattern. */
  readonly at: number;
}

interface Frame {
  readonly start: Token;
  /** An open-ended repeat sits somewhere inside. */
  inner: boolean;
  /** A group inside is repeated without limit. */
  nested: boolean;
  /** The atoms repeated without limit directly or in groups inside. */
  atoms: Token[];
  /** The first token inside the group. */
  first: Token | undefined;
  alternatives: string[];
  current: string;
}

/** Whether one alternative is the other, or begins with it, so both can match the same text. */
const overlap = (a: string, b: string): "same" | "prefix" | undefined => {
  if (a === "" || b === "") return undefined;
  if (a === b) return "same";
  return a.startsWith(b) || b.startsWith(a) ? "prefix" : undefined;
};

/** The one character a token must match, when it is plain text or an escaped symbol. */
function delimiterOf(token: Token | undefined): string | undefined {
  if (token === undefined) return undefined;
  if (token.kind === "literal") return token.text[0];
  if (
    token.kind === "escape" &&
    token.text.length === 2 &&
    !/[A-Za-z0-9]/u.test(token.text[1] ?? "")
  )
    return token.text[1];
  return undefined;
}

/** Whether the atom (an escape, a class, a dot or a letter) can match the character. */
function canMatch(atom: string, char: string): boolean {
  try {
    return new RegExp(`^(?:${atom})$`, "s").test(char);
  } catch {
    return true;
  }
}

/**
 * Patterns likely to backtrack badly: an open-ended repeat inside a repeated group, repeated
 * alternatives that can match the same text, and the same open-ended repeat twice in a row.
 * A repeated group that starts with a character none of its inner repeats can match (such as
 * `(?:\.\w+)+`) is not flagged. A heuristic over the tokens: it misses some and can flag harmless patterns.
 */
export function risks(tokens: readonly Token[]): Risk[] {
  const found: Risk[] = [];
  const stack: Frame[] = [];
  let previous: Token | undefined;
  let repeated: { atom: string; index: number; at: number } | undefined;
  tokens.forEach((token, at) => {
    const next = tokens[at + 1];
    const frame = stack.at(-1);
    if (frame && frame.first === undefined) frame.first = token;
    if (token.kind === "open") {
      stack.push({
        start: token,
        inner: false,
        nested: false,
        atoms: [],
        first: undefined,
        alternatives: [],
        current: "",
      });
    } else if (token.kind === "alt") {
      if (frame) {
        frame.alternatives.push(frame.current);
        frame.current = "";
      }
    } else if (token.kind === "close") {
      const closed = stack.pop();
      if (closed) {
        const parent = stack.at(-1);
        const hasChoice = closed.alternatives.length > 0;
        closed.alternatives.push(closed.current);
        const repeats = next?.kind === "quant" && next.unbounded === true;
        const delimiter = delimiterOf(closed.first);
        const delimited =
          !hasChoice &&
          !closed.nested &&
          delimiter !== undefined &&
          closed.atoms.every((atom) => !canMatch(atom.text, delimiter));
        if (repeats && closed.inner && !delimited)
          found.push({
            level: "high",
            message: `Nested repeat at ${closed.start.at}: the group is repeated without limit and repeats something inside, so a text that nearly matches can take exponential time.`,
            at: closed.start.at,
          });
        if (repeats) {
          const list = closed.alternatives;
          let worst: "same" | "prefix" | undefined;
          for (let i = 0; i < list.length; i++)
            for (let j = i + 1; j < list.length; j++) {
              const kind = overlap(list[i] ?? "", list[j] ?? "");
              if (kind === "same" || (kind === "prefix" && worst === undefined)) worst = kind;
            }
          if (worst !== undefined)
            found.push({
              level: worst === "same" ? "high" : "medium",
              message: `Overlapping alternatives at ${closed.start.at}: a repeated group offers choices that can match the same text.`,
              at: closed.start.at,
            });
        }
        if (parent) {
          parent.inner ||= closed.inner || repeats;
          parent.nested ||= closed.nested || repeats;
          parent.atoms.push(...closed.atoms);
          parent.current += `(${closed.alternatives.join("|")})`;
        }
      }
    } else if (token.kind === "quant") {
      if (token.unbounded === true && frame) frame.inner = true;
      if (token.unbounded === true && previous && previous.kind !== "close") {
        frame?.atoms.push(previous);
        if (repeated?.atom === previous.text && repeated.index === at - 2)
          found.push({
            level: "medium",
            message: `The open-ended repeat of ${previous.text} appears twice in a row at ${repeated.at}: the work grows with the square of the text length.`,
            at: repeated.at,
          });
        repeated = { atom: previous.text, index: at, at: previous.at };
      }
    } else if (frame) frame.current += token.text;
    previous = token;
  });
  return found.filter(
    (risk, i) =>
      found.findIndex((other) => other.at === risk.at && other.level === risk.level) === i,
  );
}
