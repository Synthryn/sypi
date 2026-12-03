import { DEFAULT_MAX_PAGES } from "./tools.ts";

/** The `maxPages` package setting (1 to 200); a missing, unreadable or out-of-range value keeps the default. */
export function maxPagesOf(raw: string | undefined): number {
  let value: unknown;
  try {
    value =
      raw === undefined ? undefined : (JSON.parse(raw) as { maxPages?: unknown } | null)?.maxPages;
  } catch {
    return DEFAULT_MAX_PAGES;
  }
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 200
    ? value
    : DEFAULT_MAX_PAGES;
}
