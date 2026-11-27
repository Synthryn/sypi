/** What one page of a contribution registry may hold. */
export interface PageBudget {
  /** Bytes available to items on a page, after the snapshot's own fields. */
  readonly bytes: number;
  /** Most records, and most deliveries, a page may hold. */
  readonly entries: number;
  /** Bytes the first page also spends on the layout. */
  readonly firstReserve: number;
}

export interface Page {
  readonly records: readonly number[];
  readonly deliveries: readonly number[];
}

/**
 * Splits a registry into pages that each fit one frame: indexes into the records, then into the
 * deliveries, in order. An item larger than a page gets a page of its own, which the frame check
 * then refuses; there is always at least one page.
 */
export function planPages(
  recordCosts: readonly number[],
  deliveryCosts: readonly number[],
  budget: PageBudget,
): readonly Page[] {
  const pages: { records: number[]; deliveries: number[] }[] = [];
  let page = { records: [] as number[], deliveries: [] as number[] };
  let used = budget.firstReserve;
  const place = (kind: "records" | "deliveries", index: number, cost: number): void => {
    const held = page[kind].length;
    const empty = page.records.length + page.deliveries.length === 0;
    if (!empty && (used + cost > budget.bytes || held >= budget.entries)) {
      pages.push(page);
      page = { records: [], deliveries: [] };
      used = 0;
    }
    page[kind].push(index);
    used += cost;
  };
  recordCosts.forEach((cost, index) => place("records", index, cost));
  deliveryCosts.forEach((cost, index) => place("deliveries", index, cost));
  pages.push(page);
  return pages;
}
