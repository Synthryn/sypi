import { ECOSYSTEMS, type Configuration, type Ecosystem } from "./config.ts";
import { severity, STATUSES, type Judged, type Status } from "./policy.ts";

export const NONE = "(none)";
export const STATUS_FILTERS = ["all", "offenders", ...STATUSES] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export interface Filter {
  readonly ecosystem: Ecosystem | "all";
  readonly status: StatusFilter;
  /** A license expression as counted (`MIT`), `(none)`, or "" for any. */
  readonly license: string;
  readonly query: string;
  readonly direct: boolean;
}
export const ANY: Filter = {
  ecosystem: "all",
  status: "all",
  license: "",
  query: "",
  direct: false,
};

export const label = (license: string): string => (license === "" ? NONE : license);

/** The packages that pass the filter, worst first. */
export function filtered(list: readonly Judged[], filter: Filter): Judged[] {
  const query = filter.query.toLowerCase();
  return list
    .filter(
      (pkg) =>
        (filter.ecosystem === "all" || pkg.ecosystem === filter.ecosystem) &&
        (filter.status === "all" ||
          (filter.status === "offenders" ? pkg.status !== "ok" : pkg.status === filter.status)) &&
        (filter.license === "" ||
          label(pkg.license).toLowerCase() === filter.license.toLowerCase()) &&
        (query === "" || pkg.name.toLowerCase().includes(query)) &&
        (!filter.direct || pkg.direct),
    )
    .toSorted(
      (a, b) =>
        severity(b.status) - severity(a.status) ||
        a.ecosystem.localeCompare(b.ecosystem) ||
        a.name.localeCompare(b.name),
    );
}

export interface Count {
  readonly license: string;
  readonly count: number;
  readonly status: Status;
}

/** How many packages use each license, the most used first; the status is the worst among them. */
export function countLicenses(list: readonly Judged[]): Count[] {
  const by = new Map<string, { count: number; status: Status }>();
  for (const pkg of list) {
    const key = label(pkg.license);
    const known = by.get(key) ?? { count: 0, status: "ok" as Status };
    by.set(key, {
      count: known.count + 1,
      status: severity(pkg.status) > severity(known.status) ? pkg.status : known.status,
    });
  }
  return [...by.entries()]
    .map(([license, value]) => ({ license, ...value }))
    .toSorted((a, b) => b.count - a.count || a.license.localeCompare(b.license));
}

export interface Totals {
  readonly total: number;
  readonly status: Readonly<Record<Status, number>>;
  readonly ecosystems: Readonly<Record<string, number>>;
}

export function totals(list: readonly Judged[]): Totals {
  const status: Record<Status, number> = { ok: 0, copyleft: 0, unknown: 0, denied: 0 };
  const ecosystems: Record<string, number> = {};
  for (const pkg of list) {
    status[pkg.status]++;
    ecosystems[pkg.ecosystem] = (ecosystems[pkg.ecosystem] ?? 0) + 1;
  }
  return { total: list.length, status, ecosystems };
}

export const glyph = (status: Status, config: Configuration): string =>
  config[`${status}Glyph` as "okGlyph"];

export const ecosystemsPresent = (list: readonly Judged[]): Ecosystem[] =>
  ECOSYSTEMS.filter((name) => list.some((pkg) => pkg.ecosystem === name));
