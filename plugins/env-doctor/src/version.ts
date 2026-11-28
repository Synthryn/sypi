/** Up to three numbers: `20` is any 20.x.y, `20.11` any 20.11.z, `20.11.1` exactly that. */
export type Parts = readonly number[];
type Op = "=" | "!=" | ">=" | ">" | "<" | "<=" | "^" | "~" | "~=";
interface Comparator {
  readonly op: Op;
  readonly parts: Parts;
}
/** A version requirement: OR of sets, each set an AND of comparators. `null` sets mean any version satisfies. */
export interface Want {
  readonly raw: string;
  readonly sets: readonly (readonly Comparator[])[] | null;
}

const pad = (parts: Parts): [number, number, number] => [
  parts[0] ?? 0,
  parts[1] ?? 0,
  parts[2] ?? 0,
];
const compare = (a: Parts, b: Parts) => {
  const [x, y] = [pad(a), pad(b)];
  for (let at = 0; at < 3; at++) {
    const delta = (x[at] as number) - (y[at] as number);
    if (delta !== 0) return delta;
  }
  return 0;
};
/** The first version after everything the partial `w` stands for: `1.2` -> 1.3.0. */
const bump = (w: Parts): Parts =>
  w.length === 1
    ? [(w[0] as number) + 1]
    : w.length === 2
      ? [w[0] as number, (w[1] as number) + 1]
      : [w[0] as number, w[1] as number, (w[2] as number) + 1];
const caret = (w: Parts): Parts => {
  if ((w[0] ?? 0) > 0 || w.length === 1) return [(w[0] ?? 0) + 1];
  if ((w[1] ?? 0) > 0 || w.length === 2) return [0, (w[1] ?? 0) + 1];
  return [0, 0, (w[2] ?? 0) + 1];
};

function holds({ op, parts: w }: Comparator, v: Parts): boolean {
  const prefix = () => w.every((part, at) => v[at] === part);
  switch (op) {
    case "=":
      return prefix();
    case "!=":
      return !prefix();
    case ">=":
      return compare(v, w) >= 0;
    case ">":
      return compare(v, bump(w)) >= 0;
    case "<":
      return compare(v, w) < 0;
    case "<=":
      return compare(v, bump(w)) < 0;
    case "^":
      return compare(v, w) >= 0 && compare(v, caret(w)) < 0;
    case "~":
      return (
        compare(v, w) >= 0 &&
        compare(v, w.length === 1 ? bump(w) : [w[0] as number, (w[1] as number) + 1]) < 0
      );
    case "~=":
      return (
        compare(v, w) >= 0 &&
        compare(
          v,
          w.length <= 2 ? [(w[0] as number) + 1] : [w[0] as number, (w[1] as number) + 1],
        ) < 0
      );
  }
}

const PART = String.raw`\d+(?:\.(?:\d+|[xX*]))?(?:\.(?:\d+|[xX*]))?`;
const numbers = (text: string): Parts =>
  text
    .split(".")
    .filter((piece) => /^\d+$/u.test(piece))
    .slice(0, 3)
    .map(Number);

const NPM_TOKEN = new RegExp(
  String.raw`(\^|~>?|>=|<=|>|<|=)?\s*v?(${PART})(?:[-+][\w.+-]*)?`,
  "gu",
);
function npmSet(text: string): Comparator[] | undefined {
  const hyphen = /^v?(\S+)\s+-\s+v?(\S+)$/u.exec(text);
  const set = hyphen ? `>=${hyphen[1]} <=${hyphen[2]}` : text;
  if (/^[*xX]?$/u.test(set.trim())) return [];
  const found = [...set.matchAll(NPM_TOKEN)];
  if (found.length === 0 || set.replace(NPM_TOKEN, "").trim() !== "") return undefined;
  return found.map((match) => {
    const op = (match[1] === undefined ? "=" : match[1] === "~>" ? "~" : match[1]) as Op;
    return { op, parts: numbers(match[2] as string) };
  });
}

const PEP_CLAUSE = /^(===|==|!=|>=|<=|~=|>|<)\s*(\d+(?:\.\d+)*)(?:\.\*)?$/u;
function pepSet(text: string): Comparator[] | undefined {
  const out: Comparator[] = [];
  for (const clause of text.split(",")) {
    const match = PEP_CLAUSE.exec(clause.trim());
    if (!match) return undefined;
    const op = match[1] === "===" || match[1] === "==" ? "=" : (match[1] as Op);
    out.push({ op, parts: numbers(match[2] as string) });
  }
  return out;
}

/** Parses `raw`; `undefined` when it is not a version requirement (`lts/*`, `stable`, `system`...). */
export function parseWant(raw: string, dialect: "npm" | "pep" = "npm"): Want | undefined {
  const text = raw.trim();
  if (text === "") return undefined;
  const sets: Comparator[][] = [];
  for (const piece of dialect === "npm" ? text.split("||") : [text]) {
    const set = (dialect === "npm" ? npmSet : pepSet)(piece.trim());
    if (!set) return undefined;
    sets.push(set);
  }
  return { raw: text, sets: sets.some((set) => set.length === 0) ? null : sets };
}

export const satisfies = (want: Want, installed: Parts): boolean =>
  want.sets === null || want.sets.some((set) => set.every((item) => holds(item, installed)));

/** The version to put in an install command: the first number in what the project asks for. */
export const installVersion = (raw: string): string =>
  /\d+(?:\.\d+){0,2}/u.exec(raw)?.[0] ?? "latest";

/** The version a tool printed: `v20.11.1`, `Python 3.12.1`, `go1.22.1`, java's `"1.8.0_292"` (8). */
export function parseInstalled(output: string, tool: string): Parts | undefined {
  if (tool === "java") {
    const quoted = /version "(\d+(?:\.\d+){0,2})/u.exec(output)?.[1];
    if (quoted !== undefined) {
      const found = numbers(quoted);
      return found[0] === 1 && found.length > 1 ? found.slice(1) : found;
    }
  }
  const text =
    /(?<![\d.])(\d+\.\d+(?:\.\d+)?)/u.exec(output)?.[1] ??
    /(?<![\d.])(\d+)(?![\d.])/u.exec(output)?.[1];
  return text === undefined ? undefined : numbers(text);
}

export const show = (parts: Parts): string => parts.join(".");
