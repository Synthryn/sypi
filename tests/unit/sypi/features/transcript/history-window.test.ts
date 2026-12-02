import { expect, it } from "vitest";
import type { HistoryPage } from "../../../../../apps/sypi/src/runtime/control.ts";
import { createHistoryWindow } from "../../../../../apps/sypi/src/features/transcript/history.ts";

const page = (index: number): HistoryPage => ({
  cursor: `page-${index}`,
  next: index === 8 ? null : `page-${index + 1}`,
  entries: Array.from({ length: 8 }, (_, part) => ({
    id: `saved-${index}-${part}`,
    role: "assistant" as const,
    text: `older ${index}/${part}`,
  })),
});

it("evicts distant text pages and refetches their exact cursors in either direction", () => {
  const window = createHistoryWindow(() => 3);
  expect(window.request("older")).toEqual({ index: 0 });
  for (let index = 0; index < 6; index++) {
    window.accept(index, page(index));
    expect(window.view().entries.length).toBeLessThanOrEqual(24);
  }
  expect(window.view().gap).toBe(true);
  expect(window.view().entries[0]?.id).toBe("saved-5-0");
  expect(window.request("newer")).toEqual({ cursor: "page-2", index: 2 });
  window.accept(2, page(2));
  expect(window.request("older")).toEqual({ cursor: "page-5", index: 5 });
  expect(window.view().entries.at(-1)?.id).toBe("saved-2-7");
  window.accept(5, page(5));
  expect(window.view().entries[0]?.id).toBe("saved-5-0");
});

it("has nothing newer than the live end and nothing older than the first saved page", () => {
  const window = createHistoryWindow(() => 2);
  window.accept(0, { ...page(0), next: null });
  expect(window.request("newer")).toBeNull();
  expect(window.request("older")).toBeNull();
  expect(window.view()).toMatchObject({ gap: false, atStart: true });
});
