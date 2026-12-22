import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import {
  PALETTE_CLEAR_RECENTS,
  PALETTE_OPEN,
  createPaletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import {
  createRecents,
  memoryStorage,
} from "../../../../../apps/sypi/src/features/palette/recents.ts";

const POLICY = { keep: 3, halfLifeDays: 10 };
const DAY = 86_400_000;

describe("recents memory", () => {
  it("ranks an often-chosen entry above a single recent one, and lets old uses fade", () => {
    let now = 0;
    const recents = createRecents(memoryStorage(), () => now);
    for (let i = 0; i < 4; i += 1) recents.record("p", "commands:often", POLICY);
    now += DAY;
    recents.record("p", "commands:once", POLICY);
    expect(recents.top("p", 5, POLICY)).toEqual(["commands:often", "commands:once"]);
    now += 60 * DAY;
    recents.record("p", "commands:once", POLICY);
    expect(recents.top("p", 5, POLICY)).toEqual(["commands:once", "commands:often"]);
  });

  it("forgets the weakest entries past the cap and keeps profiles apart", () => {
    let now = 0;
    const recents = createRecents(memoryStorage(), () => now);
    for (const id of ["a", "b", "c", "d"]) {
      now += 1000;
      recents.record("p", `commands:${id}`, POLICY);
    }
    expect(recents.top("p", 10, POLICY)).toEqual(["commands:d", "commands:c", "commands:b"]);
    expect(recents.top("other", 10, POLICY)).toEqual([]);
  });

  it("reads what an earlier run saved and survives a damaged file", () => {
    const storage = memoryStorage();
    createRecents(storage).record("p", "commands:x", POLICY);
    expect(createRecents(storage).top("p", 5, POLICY)).toEqual(["commands:x"]);
    storage("p").write("{not json");
    expect(createRecents(storage).top("p", 5, POLICY)).toEqual([]);
  });
});

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const storage = memoryStorage();
  const m = await mountFeature(createPaletteFeature({ recents: storage }), ["palette"], {
    settings,
    rows: 30,
  });
  unmount = () => m.view.unmount();
  const ran: string[] = [];
  for (const [id, title] of [
    ["alpha.run", "Alpha action"],
    ["omega.run", "Omega action"],
  ] as const) {
    m.actions.register({ id, title, run: () => void ran.push(id) });
  }
  const choose = async (query: string) => {
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    await m.view.user.keyboard(query);
    await m.view.user.keyboard("{Enter}");
    await m.settle();
  };
  return { ...m, ran, choose, storage };
}

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

describe("palette recents", () => {
  it("lists what was chosen first, under its own heading, once", async () => {
    const m = await mount();
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).not.toContain("Recent");
    expect(rowOf(m.view.frame(), "Alpha action")).toBeLessThan(
      rowOf(m.view.frame(), "Omega action"),
    );
    await m.view.user.keyboard("{Escape}");
    await m.choose("omega");
    expect(m.ran).toEqual(["omega.run"]);
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const frame = m.view.frame();
    expect(rowOf(frame, "Recent")).toBeGreaterThanOrEqual(0);
    expect(rowOf(frame, "Omega action")).toBeLessThan(rowOf(frame, "Alpha action"));
    expect(frame.split("\n").filter((line) => line.includes("Omega action"))).toHaveLength(1);
  });

  it("runs a recent entry like the original and keeps it recent", async () => {
    const m = await mount();
    await m.choose("omega");
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["omega.run", "omega.run"]);
  });

  it("neither remembers nor lists anything while the setting is off", async () => {
    const m = await mount({ palette: { recents: false } });
    await m.choose("omega");
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).not.toContain("Recent");
    expect(m.storage("Default").read()).toBeUndefined();
  });

  it("takes the heading from settings and shows as many as asked", async () => {
    const m = await mount({ palette: { recentsTitle: "Lately", recentsShown: 1 } });
    await m.choose("omega");
    await m.choose("alpha");
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("Lately");
    // One entry under Lately; the other stays in Commands.
    expect(rowOf(frame, "Alpha action")).toBeLessThan(rowOf(frame, "Omega action"));
    expect(rowOf(frame, "Lately")).toBeLessThan(rowOf(frame, "Alpha action"));
    expect(rowOf(frame, "Commands")).toBeGreaterThan(rowOf(frame, "Alpha action"));
  });

  it("keeps each profile's recents apart and clears them on request", async () => {
    const m = await mount();
    await m.choose("omega");
    m.app.set((state) => ({
      ...state,
      runtime: { profile: "Work", workspace: "/work/project" },
    }));
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).not.toContain("Recent");
    await m.view.user.keyboard("{Escape}");
    m.app.set((state) => ({
      ...state,
      runtime: { profile: "Default", workspace: "/work/project" },
    }));
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Recent");
    await m.view.user.keyboard("{Escape}");
    await m.actions.run(PALETTE_CLEAR_RECENTS);
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).not.toContain("Recent");
  });
});
