import type { Configuration } from "./config.ts";
import type { Judged } from "./policy.ts";
import { countLicenses, filtered, totals, type Filter } from "./report.ts";
import type { Scan } from "./types.ts";

/** What `licenses.report` returns: counts per license, and the packages that passed the filter. */
export interface Result {
  readonly type: string;
  readonly summary: string;
  readonly status: "ok" | "refused";
  readonly total: number;
  readonly denied: number;
  readonly copyleft: number;
  readonly unknown: number;
  readonly ecosystems: string[];
  /** [license, packages, worst status] */
  readonly licenses: string[][];
  readonly columns: string[];
  readonly rows: string[][];
  readonly text: string;
  readonly truncated: boolean;
  readonly refused: boolean;
}

export const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;
const cell = (value: string) => clip(value.replaceAll(/\s+/gu, " "), 200);

export const blank = (over: Partial<Result>): Result => ({
  type: "licenses",
  summary: "",
  status: "ok",
  total: 0,
  denied: 0,
  copyleft: 0,
  unknown: 0,
  ecosystems: [],
  licenses: [],
  columns: [],
  rows: [],
  text: "",
  truncated: false,
  refused: false,
  ...over,
  ...(over.summary === undefined ? {} : { summary: clip(over.summary, 512) }),
  ...(over.text === undefined ? {} : { text: clip(over.text, 65000) }),
});

/** A refused call is an ordinary result: a failed invocation reaches the model only as "denied by policy". */
export const refusal = (reason: string): Result =>
  blank({ type: "refused", status: "refused", summary: reason, text: reason, refused: true });

export function shape(
  all: readonly Judged[],
  scan: Scan,
  filter: Filter,
  config: Configuration,
  limit: number,
): Result {
  const sum = totals(all);
  const shown = filtered(all, filter);
  const rows = shown.slice(0, limit);
  // Counts ignore the verdict and license filters, so "offenders only" still shows how the rest is licensed.
  const counts = countLicenses(filtered(all, { ...filter, status: "all", license: "" }));
  const lines = rows.map(
    (pkg) =>
      `${pkg.status}  ${pkg.name}@${pkg.version} (${pkg.ecosystem}) ${pkg.license || "no license"}${pkg.why === "" ? "" : ` - ${pkg.why}`}`,
  );
  const cut = shown.length > rows.length;
  const text = [
    ...lines,
    ...(cut ? [`… ${shown.length - rows.length} more: raise limit or narrow the filter`] : []),
    ...scan.notes,
  ].join("\n");
  return blank({
    total: sum.total,
    denied: sum.status.denied,
    copyleft: sum.status.copyleft,
    unknown: sum.status.unknown,
    ecosystems: Object.entries(sum.ecosystems).map(([name, count]) => `${name} ${count}`),
    licenses: counts
      .slice(0, 50)
      .map((entry) => [entry.license, String(entry.count), entry.status]),
    columns: ["status", "package", "version", "ecosystem", "license", "why"],
    rows: rows.map((pkg) => [
      pkg.status,
      cell(pkg.name),
      cell(pkg.version),
      pkg.ecosystem,
      cell(pkg.license || "(none)"),
      cell(pkg.why),
    ]),
    text: text.slice(0, config.outputBytes),
    truncated: cut || scan.truncated || text.length > config.outputBytes,
    summary:
      sum.total === 0
        ? "No installed dependencies were found (no node_modules, site-packages, Cargo.lock or go.sum with downloaded sources)."
        : `${plural(sum.total, "package")}: ${sum.status.denied} denied, ${sum.status.copyleft} copyleft, ${sum.status.unknown} unknown license, ${sum.status.ok} fine.${shown.length === sum.total ? "" : ` ${plural(shown.length, "package")} match the filter.`}`,
  });
}
