import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mount } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mount>>;

const WORDS = Array.from({ length: 120 }, (_, at) => `word${String(at + 1).padStart(3, "0")}`);
const REST = /Show rest/u;
const option = (label: string) => ({ label, description: null });

const inSight = (t: Mounted): string[] => t.view.frame().match(/word\d+/gu) ?? [];

/** Turns the mouse wheel over the request by so many rows, in one go. */
const wheel = async (t: Mounted, rows: number): Promise<void> => {
  await t.view.user.scroll(t.view.getByText(new RegExp(inSight(t)[0] ?? "", "u")), rows);
  await t.settle();
};
const press = async (t: Mounted, name: RegExp): Promise<void> => {
  await t.view.user.press(t.view.getByRole("button", { name }));
  await t.settle();
};
const guard = async (t: Mounted): Promise<void> => {
  await vi.advanceTimersByTimeAsync(1000);
  await t.settle();
};

/** A long request of a package, jumped to its end in one step; `seen` holds the words in sight so far. */
async function jumped(columns: number, rows: number) {
  const t = await mount({ ask: { permissionGuardMillis: 1000 } }, { columns, rows });
  await t.ask("q1", {
    mode: "single",
    question: WORDS.join(" "),
    options: [option("Deny"), option("Allow once"), option("Allow for this session")],
    recommended: ["Deny"],
    origin: { id: "sypi-goal", origin: "registry.example/goal" },
  });
  const seen = new Set(inSight(t));
  await wheel(t, 500);
  for (const word of inSight(t)) seen.add(word);
  expect(inSight(t)).toContain("word120");
  expect(seen.size).toBeLessThan(WORDS.length);
  return { t, seen };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

it.each([
  [40, 12],
  [40, 20],
  [60, 16],
])(
  "shows the rest from its first unread row until all of a request was in sight (%dx%d)",
  async (columns, rows) => {
    const { t, seen } = await jumped(columns, rows);
    try {
      for (let page = 0; page < 80 && t.view.queryByRole("button", { name: REST }); page++) {
        await guard(t);
        const first = WORDS.find((word) => !seen.has(word));
        await press(t, REST);
        expect(inSight(t)).toContain(first);
        for (const word of inSight(t)) seen.add(word);
        // A press before the guard's time is up neither pages on nor grants.
        const before = inSight(t);
        await press(t, t.view.queryByRole("button", { name: REST }) ? REST : /Allow once/u);
        expect(inSight(t)).toEqual(before);
        expect(t.control.answers).toEqual([]);
      }
      expect([...seen].toSorted()).toEqual(WORDS);
      await guard(t);
      await press(t, /Allow once/u);
      expect(t.control.answers).toHaveLength(1);
    } finally {
      await t.view.unmount();
    }
  },
);

it("is allowed once the skipped rows were scrolled through on the way back up", async () => {
  const { t } = await jumped(60, 16);
  try {
    expect(t.view.queryByRole("button", { name: REST })).not.toBeNull();
    for (let row = 0; row < 60 && !inSight(t).includes("word001"); row++) await wheel(t, -1);
    await guard(t);
    await press(t, /Allow once/u);
    expect(t.control.answers).toHaveLength(1);
  } finally {
    await t.view.unmount();
  }
});
