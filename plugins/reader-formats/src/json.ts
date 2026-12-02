import { Unsupported } from "./paths.ts";
interface Slice {
  readonly text: string;
  readonly total: number;
  readonly type: string;
}

type Step =
  | { kind: "key"; key: string }
  | { kind: "index"; index: number }
  | { kind: "all" }
  | { kind: "range"; from: number; to: number | undefined };

/** A jq-like subset: `.a.b`, `["k"]`, `[0]`, `[-1]`, `[2:5]`, `[*]`, then `| length`, `| keys` or `| type`. */
function parse(query: string): { steps: Step[]; pipe: string | undefined } {
  const [pathPart = "", ...rest] = query.split(/\s*\|\s*/u);
  if (rest.length > 1) throw new Error("Only one trailing | length, | keys or | type is supported");
  const pipe = rest[0];
  if (pipe !== undefined && !["length", "keys", "type"].includes(pipe))
    throw new Error(`Unsupported function ${pipe}; use length, keys or type`);
  const steps: Step[] = [];
  const text = pathPart.trim();
  let i = text.startsWith(".") ? 1 : 0;
  if (text === "" || text === ".") return { steps, pipe };
  while (i < text.length) {
    const c = text[i];
    if (c === ".") {
      i++;
      continue;
    }
    if (c === "[") {
      const end = text.indexOf("]", i);
      if (end < 0) throw new Error("Unclosed [ in query");
      const inner = text.slice(i + 1, end).trim();
      const quoted = /^"((?:[^"\\]|\\.)*)"$/u.exec(inner);
      const range = /^(-?\d*)\s*:\s*(-?\d*)$/u.exec(inner);
      if (inner === "" || inner === "*") steps.push({ kind: "all" });
      else if (/^-?\d+$/u.test(inner)) steps.push({ kind: "index", index: Number(inner) });
      else if (range)
        steps.push({
          kind: "range",
          from: range[1] ? Number(range[1]) : 0,
          to: range[2] ? Number(range[2]) : undefined,
        });
      else if (quoted) steps.push({ kind: "key", key: String(JSON.parse(`"${quoted[1] ?? ""}"`)) });
      else throw new Error(`Cannot parse [${inner}]`);
      i = end + 1;
      continue;
    }
    const m = /^[^.[\s]+/u.exec(text.slice(i));
    if (!m) throw new Error(`Unexpected character ${c} in query`);
    steps.push({ kind: "key", key: m[0] });
    i += m[0].length;
  }
  return { steps, pipe };
}

const typeOf = (value: unknown): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

function walk(values: unknown[], step: Step): unknown[] {
  return values.flatMap((value): unknown[] => {
    if (step.kind === "key")
      return typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        Object.hasOwn(value, step.key)
        ? [(value as Record<string, unknown>)[step.key]]
        : [];
    if (!Array.isArray(value)) {
      if (step.kind === "all" && typeof value === "object" && value !== null)
        return Object.values(value);
      return [];
    }
    if (step.kind === "all") return value;
    if (step.kind === "index")
      return value.length > 0 && step.index < value.length ? [value.at(step.index)] : [];
    return [value.slice(step.from, step.to)];
  });
}

/** Evaluates `query` on `data` and pretty-prints characters `offset..offset+max` of the result. */
export function queryJson(data: unknown, query: string, offset: number, max: number): Slice {
  const { steps, pipe } = parse(query);
  let values: unknown[] = [data];
  for (const step of steps) values = walk(values, step);
  const fanOut = steps.some((s) => s.kind === "all");
  if (values.length === 0) throw new Error("The query matched nothing");
  let result: unknown = fanOut ? values : values[0];
  if (pipe === "length")
    result =
      typeof result === "string" || Array.isArray(result)
        ? result.length
        : typeof result === "object" && result !== null
          ? Object.keys(result).length
          : (() => {
              throw new Error(`length is not defined for ${typeOf(result)}`);
            })();
  else if (pipe === "keys")
    result = Array.isArray(result)
      ? result.map((_, index) => index)
      : typeof result === "object" && result !== null
        ? Object.keys(result)
        : (() => {
            throw new Error(`keys is not defined for ${typeOf(result)}`);
          })();
  else if (pipe === "type") result = typeOf(result);
  const pretty = JSON.stringify(result, null, 2) ?? "null";
  const length = Array.isArray(result) ? ` (${result.length})` : "";
  return {
    text: pretty.slice(offset, offset + max),
    total: pretty.length,
    type: `${typeOf(result)}${length}`,
  };
}

/** Parses a JSON document, falling back to JSON Lines (one value per line) as an array. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
    if (lines.length < 2)
      throw new Unsupported(
        `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    try {
      return lines.map((line) => JSON.parse(line) as unknown);
    } catch {
      throw new Unsupported(
        `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    }
  }
}
