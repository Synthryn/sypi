import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { openDataset } from "./dataset.ts";
import { Refusal } from "./infer.ts";
import { plural, shown } from "./nodes.ts";
import { run, type Sort } from "./query.ts";

export interface Table {
  readonly type: string;
  readonly summary: string;
  readonly count: number;
  readonly columns: string[];
  readonly rows: string[][];
  readonly truncated: boolean;
}

const KEYS = ["file", "table", "filter", "columns", "sort", "limit"];

/** The column a sort text names (`age`, `age desc`, `-age`) and whether it runs downward. */
export function sortOf(text: string, columns: readonly string[]): Sort {
  const m = /^(-?)(.+?)(?:\s+(asc|desc))?$/iu.exec(text.trim());
  const name = (m?.[2] ?? "").toLowerCase();
  const column = columns.findIndex((c) => c.toLowerCase() === name);
  if (column < 0) throw new Refusal(`Cannot sort by "${text}": no such column.`);
  return { column, descending: m?.[1] === "-" || m?.[3]?.toLowerCase() === "desc" };
}

/** `data.query`: the rows of a data file that match a filter, read-only and bounded. */
export async function query(
  workspace: string,
  input: PluginHostJson,
  config: Configuration,
): Promise<Table> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  for (const key of Object.keys(input)) if (!KEYS.includes(key)) throw new Error("Invalid input");
  const given = input as Record<string, PluginHostJson>;
  const text = (key: string, max: number) => {
    const value = given[key] ?? "";
    if (typeof value !== "string" || value.length > max)
      throw new Error(`${key} must be text of at most ${max} characters`);
    return value;
  };
  const file = text("file", 500);
  const wanted = given["columns"];
  if (
    wanted !== undefined &&
    (!Array.isArray(wanted) || wanted.length > 32 || wanted.some((c) => typeof c !== "string"))
  )
    throw new Error("columns must be a list of up to 32 column names");
  const { limit } = given;
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1 to 100");
  const data = await openDataset(workspace, file, text("table", 200), config);
  const { columns } = data.schema;
  if (columns.length === 0) throw new Refusal(data.note || "The file has no rows to query.");
  const picked =
    wanted === undefined || wanted.length === 0
      ? columns.map((_, i) => i)
      : (wanted as string[]).map((name) => {
          const at = columns.findIndex((c) => c.toLowerCase() === name.toLowerCase());
          if (at < 0)
            throw new Refusal(`No column "${name}". Columns: ${columns.slice(0, 20).join(", ")}.`);
          return at;
        });
  const sort = text("sort", 100) === "" ? undefined : sortOf(text("sort", 100), columns);
  const rows = Math.min(limit ?? config.toolRows, config.toolRows);
  const answer = await run(
    data,
    { filter: text("filter", 1000), sort, offset: 0, limit: rows },
    config,
  );
  const out = answer.rows.map((row) => picked.map((c) => shown(row[c], config, 300)));
  const cut = answer.cut ? ` The scan stopped after ${plural(answer.scanned, "row")}.` : "";
  const nulls = ` Null cells show as ${config.nullText}.`;
  return {
    type: "data-rows",
    summary:
      `${plural(answer.matches, "row")} match${answer.matches === 1 ? "es" : ""} in ${data.file}${data.table ? ` (${data.table})` : ""}${out.length < answer.matches ? `, first ${out.length} shown` : ""}.${cut}${nulls}`.slice(
        0,
        600,
      ),
    count: answer.matches,
    columns: picked.map((c) => (columns[c] as string).slice(0, 32)),
    rows: out,
    truncated: out.length < answer.matches || answer.cut,
  };
}
