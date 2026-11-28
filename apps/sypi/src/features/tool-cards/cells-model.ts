/** What one output of a cell printed. */
export interface CellOutput {
  /** `stream`, `result`, `display` or `error`; any other word draws as plain output. */
  readonly kind: string;
  readonly text: string;
}

/** One cell of a notebook-shaped result. */
export interface NotebookCell {
  readonly index: number;
  readonly kind: string;
  readonly language: string;
  /** The run count a code cell shows in its `In [n]` label; undefined for a cell that never ran. */
  readonly count: number | undefined;
  readonly source: string;
  readonly cut: boolean;
  readonly outputs: readonly CellOutput[];
  /** Pictures the cell's outputs hold (drawn below the cards from the result's `paths`). */
  readonly images: number;
}

/** A result made of cells: each with an input and the outputs it produced. */
export interface Notebook {
  readonly path: string;
  readonly language: string;
  readonly count: number;
  readonly truncated: boolean;
  readonly summary: string;
  readonly cells: readonly NotebookCell[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * A result with a `cells` list (each with an `index`, a `kind` and its `source`, and optionally
 * `outputs` of `kind` and `text`); `undefined` for any other object.
 */
export function notebookOf(value: unknown): Notebook | undefined {
  if (!isObject(value) || !Array.isArray(value["cells"])) return undefined;
  const cells: NotebookCell[] = [];
  for (const item of value["cells"] as unknown[]) {
    if (!isObject(item)) return undefined;
    const index = num(item["index"]);
    if (
      index === undefined ||
      typeof item["kind"] !== "string" ||
      typeof item["source"] !== "string"
    )
      return undefined;
    cells.push({
      index,
      kind: item["kind"],
      language: text(item["language"]),
      count: num(item["executionCount"]),
      source: item["source"],
      cut: item["sourceTruncated"] === true,
      outputs: Array.isArray(item["outputs"])
        ? item["outputs"].flatMap((out): CellOutput[] =>
            isObject(out) && typeof out["text"] === "string"
              ? [{ kind: text(out["kind"]), text: out["text"] }]
              : [],
          )
        : [],
      images: num(item["images"]) ?? 0,
    });
  }
  if (cells.length === 0 && num(value["count"]) === undefined) return undefined;
  return {
    path: text(value["path"]),
    language: text(value["language"]),
    count: num(value["count"]) ?? cells.length,
    truncated: value["truncated"] === true,
    summary: text(value["summary"]),
    cells,
  };
}
