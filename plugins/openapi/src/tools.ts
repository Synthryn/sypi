import type { Configuration } from "./config.ts";
import { clip, heading, operationText } from "./describe.ts";
import type { Entry, Fetch, Library } from "./library.ts";
import { lint, summary as count } from "./lint.ts";
import { Refusal, type Operation, type Spec } from "./spec.ts";

/** What every tool returns: a table of rows and the same as text for the model. */
export interface Result {
  readonly type: string;
  readonly summary: string;
  /** The specs that were read. */
  readonly spec: string;
  readonly status: "ok" | "refused";
  readonly columns: string[];
  readonly rows: string[][];
  readonly text: string;
  readonly truncated: boolean;
  readonly matches: number;
  readonly refused: boolean;
}

export const blank = (over: Partial<Result>): Result => ({
  type: "openapi",
  summary: "",
  spec: "",
  status: "ok",
  columns: [],
  rows: [],
  text: "",
  truncated: false,
  matches: 0,
  refused: false,
  ...over,
  ...(over.text === undefined ? {} : { text: clip(over.text, 65000) }),
  ...(over.summary === undefined ? {} : { summary: clip(over.summary, 512) }),
  ...(over.spec === undefined ? {} : { spec: clip(over.spec, 512) }),
});

/** What the model sees when a call is refused: a failed call reads to it as "denied by policy", so the reason travels as a result. */
export const refusal = (reason: string): Result =>
  blank({ type: "refused", status: "refused", summary: reason, text: reason, refused: true });

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const cell = (value: string) => clip(value.replaceAll(/\s+/gu, " "), 200);

export interface Ask {
  spec?: string;
  query?: string;
  tag?: string;
  method?: string;
  id?: string;
  limit?: number;
}

/** How well an operation answers the words: 0 when one of them is missing. */
export function score(op: Operation, words: readonly string[]): number {
  let total = 0;
  const id = op.id.toLowerCase();
  const path = op.path.toLowerCase();
  const summary = op.summary.toLowerCase();
  const tags = op.tags.join(" ").toLowerCase();
  const params = op.params.map((param) => param.name.toLowerCase()).join(" ");
  const about = op.description.toLowerCase();
  for (const word of words) {
    const got =
      (id === word ? 10 : id.includes(word) ? 6 : 0) +
      (path.includes(word) ? 5 : 0) +
      (op.method.toLowerCase() === word ? 4 : 0) +
      (summary.includes(word) ? 4 : 0) +
      (tags.includes(word) ? 3 : 0) +
      (params.includes(word) ? 2 : 0) +
      (about.includes(word) ? 1 : 0);
    if (got === 0) return 0;
    total += got;
  }
  return total;
}

/** The operations that answer an ask, best first (the document's order when there are no words). */
export function find(
  specs: readonly Spec[],
  ask: Pick<Ask, "query" | "tag" | "method">,
): { spec: Spec; op: Operation }[] {
  const words = (ask.query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
  const hits = specs.flatMap((spec) =>
    spec.operations
      .filter(
        (op) =>
          (ask.tag === undefined ||
            op.tags.some((tag) => tag.toLowerCase() === ask.tag?.toLowerCase())) &&
          (ask.method === undefined || op.method === ask.method.toUpperCase()),
      )
      .map((op) => ({ spec, op, rank: words.length === 0 ? 1 : score(op, words) }))
      .filter((hit) => hit.rank > 0),
  );
  return words.length === 0 ? hits : hits.toSorted((a, b) => b.rank - a.rank);
}

/** The specs a call reads: the one it names, else every spec file found (plus remotes already fetched). */
export async function specsFor(
  library: Library,
  config: Configuration,
  wanted: string | undefined,
  fetch: Fetch | undefined,
): Promise<{ specs: Spec[]; skipped: string[]; entries: Entry[] }> {
  const entries = await library.list(config);
  if (wanted !== undefined)
    return {
      specs: [await library.load(library.pick(entries, wanted), config, fetch)],
      skipped: [],
      entries,
    };
  const specs: Spec[] = [];
  const skipped: string[] = [];
  for (const entry of entries.slice(0, 16)) {
    try {
      if (entry.kind === "file") specs.push(await library.load(entry, config));
      else {
        const cached = await library.load(entry, config).catch(() => undefined);
        if (cached) specs.push(cached);
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      skipped.push(error.message);
    }
  }
  if (specs.length === 0)
    throw new Refusal(
      skipped.length > 0
        ? skipped.join("\n")
        : "No OpenAPI or Swagger spec was found in the workspace. Name one with the `specs` setting, or add a `remotes` entry for a URL.",
    );
  return { specs, skipped, entries };
}

export function search(specs: readonly Spec[], ask: Ask, config: Configuration): Result {
  const hits = find(specs, ask);
  const limit = Math.min(ask.limit ?? config.searchLimit, 100);
  const shown = hits.slice(0, limit);
  const what = ask.query === undefined ? "" : ` for "${ask.query}"`;
  const lines = shown.map(
    ({ spec, op }) =>
      `${specs.length > 1 ? `[${spec.name}] ` : ""}${op.method} ${op.path}${op.named ? ` (${op.id})` : ""}${op.deprecated ? ` ${config.deprecatedGlyph}` : ""}${op.summary === "" ? "" : ` - ${op.summary}`}`,
  );
  return blank({
    type: "search",
    summary:
      hits.length === 0
        ? `No operations match${what}.`
        : `${plural(hits.length, "operation")} match${hits.length === 1 ? "es" : ""}${what}${hits.length > shown.length ? `; showing ${shown.length}` : ""}.`,
    spec: specs.map((spec) => spec.name).join(", "),
    columns: ["spec", "id", "method", "path", "tags", "summary"],
    rows: shown.map(({ spec, op }) =>
      [spec.name, op.id, op.method, op.path, op.tags.join(", "), op.summary].map(cell),
    ),
    text: lines.join("\n"),
    truncated: hits.length > shown.length,
    matches: hits.length,
  });
}

/** One operation by operationId or `METHOD /path`. */
export function operation(specs: readonly Spec[], id: string, config: Configuration): Result {
  const wanted = id.trim().toLowerCase();
  const hits = specs.flatMap((spec) =>
    spec.operations
      .filter((op) => op.id.toLowerCase() === wanted || op.key.toLowerCase() === wanted)
      .map((op) => ({ spec, op })),
  );
  if (hits.length === 0) {
    const near = find(specs, { query: id }).slice(0, 5);
    throw new Refusal(
      `No operation ${id}.${near.length === 0 ? "" : ` Closest: ${near.map(({ op }) => op.id).join(", ")}.`}`,
    );
  }
  if (hits.length > 1) {
    const several = new Set(hits.map(({ spec }) => spec.name)).size > 1;
    throw new Refusal(
      several
        ? `${id} is in several specs (${hits.map(({ spec }) => spec.name).join(", ")}): name one with \`spec\`.`
        : `${id} names several operations (${hits.map(({ op }) => op.key).join(", ")}): give \`METHOD /path\`.`,
    );
  }
  const [{ spec, op }] = hits as [{ spec: Spec; op: Operation }];
  return blank({
    type: "operation",
    summary: heading(op, config),
    spec: spec.name,
    text: clip(operationText(spec, op, config), config.outputBytes),
    matches: 1,
  });
}

export function validate(specs: readonly Spec[], config: Configuration): Result {
  const rows: string[][] = [];
  const parts: string[] = [];
  let errors = 0;
  let warnings = 0;
  for (const spec of specs) {
    const issues = lint(spec, config.lintIgnore);
    const found = count(issues);
    errors += found.errors;
    warnings += found.warnings;
    parts.push(
      `${spec.name}: ${spec.kind}, ${plural(spec.operations.length, "operation")}, ${plural(found.errors, "error")}, ${plural(found.warnings, "warning")}`,
    );
    for (const issue of issues)
      rows.push(
        [
          specs.length > 1 ? spec.name : "",
          issue.severity,
          issue.code,
          issue.where,
          issue.message,
        ].map(cell),
      );
  }
  const shown = rows.slice(0, 200);
  return blank({
    type: "validate",
    summary: `${plural(errors, "error")}, ${plural(warnings, "warning")} in ${specs.map((spec) => spec.name).join(", ")}.`,
    spec: specs.map((spec) => spec.name).join(", "),
    columns: ["spec", "severity", "code", "where", "message"],
    rows: shown,
    text: clip(
      [...parts, "", ...shown.map((row) => `${row[1]} ${row[2]} ${row[3]}: ${row[4]}`)].join("\n"),
      config.outputBytes,
    ),
    truncated: rows.length > shown.length,
    matches: rows.length,
  });
}
