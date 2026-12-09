import { FLAGS, type FlagSpec } from "./table.ts";
import { UsageError } from "./usage.ts";

export interface Given {
  readonly spec: FlagSpec;
  /** A switch is true, or false when given as `--no-<name>`; a valued flag its text (`true` when its optional value was left out). */
  readonly value: string | boolean;
}

export interface Parsed {
  /** The flags in the order given. */
  readonly given: readonly Given[];
  /** The prompt words joined by single spaces. */
  readonly prompt: string | undefined;
  /** Set once a mode flag is seen: `before` are the flag tokens that preceded it, `args` everything after it. */
  readonly mode:
    | {
        readonly spec: FlagSpec;
        readonly before: readonly string[];
        readonly args: readonly string[];
      }
    | undefined;
}

/** Edit distance counting a swap of two neighbours as one edit, for the closest-match hints. */
export function distance(a: string, b: string): number {
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        next[j] = Math.min(next[j] ?? 0, (before[j - 2] ?? 0) + 1);
      }
    }
    before = row;
    row = next;
  }
  return row[b.length] ?? 0;
}

function unknownFlag(name: string): UsageError {
  if (!name.startsWith("--")) {
    return new UsageError(
      `unknown flag "${name}": the only short flags are -h, -v, -c, -r, -p and -e; every other flag starts with "--" (put "--" before a prompt that starts with "-")`,
      false,
    );
  }
  const names = FLAGS.filter((spec) => spec.hidden !== true).flatMap((spec) => [
    spec.flag,
    ...(spec.alias === undefined ? [] : [spec.alias]),
    ...(spec.negatable === true ? [`--no-${spec.flag.slice(2)}`] : []),
  ]);
  const limit = Math.max(2, Math.floor(name.length / 4));
  const near = names
    .map((candidate) => ({ candidate, score: distance(name, candidate) }))
    .filter((item) => item.score <= limit || (name.length >= 4 && item.candidate.startsWith(name)))
    .toSorted(
      (a, b) =>
        a.score - b.score ||
        Math.abs(a.candidate.length - name.length) - Math.abs(b.candidate.length - name.length),
    )[0];
  return new UsageError(
    `unknown flag "${name}"${near === undefined ? "" : `; did you mean "${near.candidate}"?`}`,
    false,
  );
}

function lookup(name: string): { spec: FlagSpec; negated: boolean } | undefined {
  const spec = FLAGS.find(
    (entry) => entry.flag === name || entry.alias === name || entry.short === name,
  );
  if (spec !== undefined) return { spec, negated: false };
  if (!name.startsWith("--no-")) return undefined;
  const base = FLAGS.find(
    (entry) => entry.negatable === true && entry.flag === `--${name.slice(5)}`,
  );
  return base === undefined ? undefined : { spec: base, negated: true };
}

/** Splits a command line into flags and prompt words per the grammar in `table.ts`. Throws a `UsageError`. */
export function parse(argv: readonly string[]): Parsed {
  const given: Given[] = [];
  const words: string[] = [];
  const raw: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index] ?? "";
    if (token === "--") {
      words.push(...argv.slice(index + 1));
      break;
    }
    if (!token.startsWith("-") || token === "-") {
      words.push(token);
      continue;
    }
    const equals = token.startsWith("--") ? token.indexOf("=") : -1;
    const name = equals > 0 ? token.slice(0, equals) : token;
    const inline = equals > 0 ? token.slice(equals + 1) : undefined;
    const found = lookup(name);
    if (found === undefined) throw unknownFlag(name);
    const { spec, negated } = found;
    if (spec.mode !== undefined) {
      if (inline !== undefined)
        throw new UsageError(`${spec.flag} takes no value; its arguments follow it`);
      if (words.length > 0) {
        throw new UsageError(
          `${spec.flag} is a mode and takes no prompt; got "${words.join(" ")}"`,
        );
      }
      return { given, prompt: undefined, mode: { spec, before: raw, args: argv.slice(index + 1) } };
    }
    raw.push(token);
    let value: string | boolean;
    if (spec.value === undefined) {
      if (inline !== undefined) throw new UsageError(`${name} takes no value`);
      value = !negated;
    } else if (inline === "") throw new UsageError(`${name} needs a value`);
    else if (inline !== undefined) value = inline;
    else if (spec.optional === true) value = true;
    else {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new UsageError(`${spec.flag} needs a value: ${spec.flag} <${spec.value}>`);
      }
      value = next;
      raw.push(next);
      index++;
    }
    if (typeof value === "string" && spec.choices !== undefined && !spec.choices.includes(value)) {
      throw new UsageError(`${spec.flag} takes ${spec.choices.join(", ")}, not "${value}"`);
    }
    if (spec.repeatable !== true && given.some((entry) => entry.spec === spec)) {
      throw new UsageError(`${spec.flag} was given twice`);
    }
    given.push({ spec, value });
  }
  return { given, prompt: words.length === 0 ? undefined : words.join(" "), mode: undefined };
}

/** The value of `flag` as given (the last one for a repeatable flag), or `undefined` when absent. */
export const valueOf = (parsed: Parsed, flag: string): string | boolean | undefined =>
  parsed.given.findLast((entry) => entry.spec.flag === flag)?.value;

export const has = (parsed: Parsed, flag: string): boolean => valueOf(parsed, flag) !== undefined;

/** The text value of `flag`, or `undefined` when absent or given without one. */
export function textOf(parsed: Parsed, flag: string): string | undefined {
  const value = valueOf(parsed, flag);
  return typeof value === "string" ? value : undefined;
}

/** Every text value of a repeatable `flag`, in order. */
export const allOf = (parsed: Parsed, flag: string): string[] =>
  parsed.given.flatMap((entry) =>
    entry.spec.flag === flag && typeof entry.value === "string" ? [entry.value] : [],
  );
