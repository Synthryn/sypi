/** How the number is found in stdout: `regex:<pattern>` (first group, else the whole match; the last match wins) or `json:<path>` (`a.b[0].c`). */
export type Extractor = (output: string) => number | undefined;

const finite = (value: unknown): number | undefined => {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

function jsonStep(root: unknown, path: string): unknown {
  let node = root;
  for (const part of path.matchAll(/[^.[\]]+/gu)) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part[0]];
  }
  return node;
}

/** Parses a metric spec; throws a message the person can act on when it is not one. */
export function extractorOf(spec: string): Extractor {
  const at = spec.indexOf(":");
  const kind = spec.slice(0, at);
  const body = spec.slice(at + 1).trim();
  if (at < 0 || body === "") throw new Error('The metric is "regex:<pattern>" or "json:<path>".');
  if (kind === "regex") {
    let pattern: RegExp;
    try {
      pattern = new RegExp(body, "gmu");
    } catch {
      throw new Error("The metric regex is not valid.");
    }
    return (output) => {
      const last = [...output.matchAll(pattern)].at(-1);
      return last === undefined ? undefined : finite(last[1] ?? last[0]);
    };
  }
  if (kind === "json") {
    return (output) => {
      const lines = output.trim().split("\n");
      // The whole output first, else the last line (benchmarks often log before they print the result).
      for (const text of [output, lines.at(-1) ?? ""]) {
        try {
          return finite(jsonStep(JSON.parse(text), body));
        } catch {
          // Not JSON; try the next candidate.
        }
      }
      return undefined;
    };
  }
  throw new Error('The metric is "regex:<pattern>" or "json:<path>".');
}

/** True when `value` beats `best` in the chosen direction. */
export const improves = (direction: "min" | "max", value: number, best: number) =>
  direction === "min" ? value < best : value > best;
