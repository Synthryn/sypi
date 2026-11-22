import { afterEach, describe, expect, it } from "vitest";
import { configWith, mountFeature } from "../testing.tsx";
import { inMemoryMemory } from "../../runtime/memory.ts";
import { MEMORY_OPEN, memoryFeature } from "./index.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const HOUR = 3_600_000;
const seed = () =>
  inMemoryMemory([
    {
      id: "m1",
      text: "Prefers tabs over spaces",
      source: "user",
      learnedAt: Date.now() - 2 * HOUR,
      where: "session alpha",
    },
    { id: "m2", text: "Deploys go through the staging cluster", source: "assistant" },
  ]);

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const source = seed();
  const m = await mountFeature(memoryFeature({ source }), ["palette"], { settings });
  unmount = () => m.view.unmount();
  await m.actions.run(MEMORY_OPEN);
  await m.settle();
  return { ...m, source };
}

type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
/** Narrows the list to one memory, so its buttons are the only ones of their kind. */
const narrowTo = async (m: Mounted, text: string) => {
  await m.view.user.keyboard(text);
  await m.settle();
};

describe("memory panel", () => {
  it("lists memories with where and when they were learned", async () => {
    const m = await mount();
    const frame = m.view.frame();
    expect(frame).toContain("Prefers tabs over spaces");
    expect(frame).toContain("Deploys go through the staging cluster");
    expect(frame).toContain("from user | learned 2 hours ago | in session alpha");
    expect(frame).toContain("2 of 2");
  });

  it("filters by the search text", async () => {
    const m = await mount();
    await m.view.user.keyboard("staging");
    await m.settle();
    expect(m.view.frame()).toContain("Deploys go through");
    expect(m.view.frame()).not.toContain("Prefers tabs");
    expect(m.view.frame()).toContain("1 of 2");
    await m.view.user.keyboard("zzz");
    await m.settle();
    expect(m.view.frame()).toContain("No memory matches.");
  });

  it("forgets after a yes, through the runtime, and the list updates", async () => {
    const m = await mount();
    await narrowTo(m, "tabs");
    await press(m, /^Forget$/u);
    expect(m.view.frame()).toContain("Forget this for good?");
    expect((await m.source.list()).ok && (await m.source.list())).toMatchObject({
      items: [{ id: "m1" }, { id: "m2" }],
    });
    await press(m, /Yes, forget/u);
    expect(m.view.frame()).not.toContain("Prefers tabs");
    expect(await m.source.list()).toMatchObject({ items: [{ id: "m2" }] });
    expect(m.view.frame()).toContain("0 of 1");
  });

  it("edits a memory and saves it through the runtime", async () => {
    const m = await mount();
    await narrowTo(m, "tabs");
    await press(m, /^Edit$/u);
    await m.view.user.keyboard(" always");
    await m.settle();
    await press(m, /^Save$/u);
    expect(await m.source.list()).toMatchObject({
      items: [{ id: "m1", text: "Prefers tabs over spaces always" }, { id: "m2" }],
    });
    expect(m.view.frame()).toContain("Prefers tabs over spaces always");
  });

  it("follows its settings", async () => {
    const m = await mount({
      memory: { title: "Brain", confirmForget: false, showProvenance: false, forgetLabel: "Drop" },
    });
    expect(m.view.frame()).toContain("Brain");
    expect(m.view.frame()).not.toContain("learned");
    await narrowTo(m, "tabs");
    await press(m, /^Drop$/u);
    expect(await m.source.list()).toMatchObject({ items: [{ id: "m2" }] });
    m.config.set(configWith({ memory: { title: "Mind" } }));
    await m.settle();
    expect(m.view.frame()).toContain("Mind");
  });

  it("shows the runtime's reason when memory cannot be read", async () => {
    const m = await mountFeature(
      memoryFeature({
        source: {
          list: () => Promise.resolve({ ok: false, reason: "memory is off" }),
          update: () => Promise.resolve({ ok: true }),
          forget: () => Promise.resolve({ ok: true }),
        },
      }),
      ["palette"],
    );
    unmount = () => m.view.unmount();
    await m.actions.run(MEMORY_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("memory is off");
  });
});
