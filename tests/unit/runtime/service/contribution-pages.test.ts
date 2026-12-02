import { expect, it } from "vitest";
import { planPages } from "../../../../packages/runtime/src/service/contribution-pages.ts";

const budget = { bytes: 100, entries: 4, firstReserve: 0 };

it("fills pages in order and starts a new one when the next item would not fit", () => {
  const pages = planPages([60, 30, 30], [50, 10], budget);
  expect(pages).toEqual([
    { records: [0, 1], deliveries: [] },
    { records: [2], deliveries: [0, 1] },
  ]);
});

it("caps the entries of one kind per page and keeps an empty registry as one page", () => {
  expect(planPages([1, 1, 1, 1, 1], [], budget)).toEqual([
    { records: [0, 1, 2, 3], deliveries: [] },
    { records: [4], deliveries: [] },
  ]);
  expect(planPages([], [], budget)).toEqual([{ records: [], deliveries: [] }]);
});

it("spends the first page's reserve and gives an oversized item a page of its own", () => {
  const pages = planPages([30, 500, 10], [], { ...budget, firstReserve: 80 });
  expect(pages).toEqual([
    { records: [0], deliveries: [] },
    { records: [1], deliveries: [] },
    { records: [2], deliveries: [] },
  ]);
});
