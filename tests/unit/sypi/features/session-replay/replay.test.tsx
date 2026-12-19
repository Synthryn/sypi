import { afterEach, describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import { mountReplay, type MountedReplay } from "./harness.tsx";

const sideBySide = (frame: string): boolean =>
  frame
    .split("\n")
    .some(
      (row) =>
        row.includes("Show in conversation") &&
        /Turn \d|Reply|read src|Approval|bash|edit src/u.test(row),
    );

let mounted: MountedReplay | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

async function mount(settings: Record<string, Record<string, unknown>> = {}, columns?: number) {
  mounted = await mountReplay(undefined, {
    settings,
    ...(columns === undefined ? {} : { columns }),
  });
  await mounted.open();
  return mounted;
}

describe("session timeline", () => {
  it("replaces the transcript with every step of the session and starts on the latest", async () => {
    const m = await mount();
    const frame = m.flat();
    expect(frame).not.toContain("TRANSCRIPT");
    expect(frame).toContain("Session timeline");
    expect(frame).toContain("fix the parser bug");
    expect(frame).toContain("read src/app.ts");
    expect(frame).toContain("Approval Allow edit of src/app.ts?");
    expect(frame).toContain("pnpm test");
    expect(frame).toContain("Failed provider went away");
    expect(frame).toContain("1.2s");
    expect(frame).toContain("Turns 2");
    expect(frame).toContain("Tool calls 3");
    expect(frame).toContain("9 of 9");
  });

  it("steps with the arrow keys and shows the selected step's own detail", async () => {
    const m = await mount();
    await m.keys("{Home}");
    expect(m.flat()).toContain("1 of 9");
    expect(m.flat()).toContain("Show in conversation");
    await m.keys("{ArrowRight}{ArrowRight}");
    expect(m.flat()).toContain("3 of 9");
    expect(m.flat()).toContain("output of c1");
    await m.keys("{ArrowRight}");
    expect(m.flat()).toContain("approved");
    await m.keys("{ArrowRight}");
    expect(m.flat()).toContain("- old line");
    expect(m.flat()).toContain("+ new line");
    await m.keys("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(m.flat()).toContain("2 of 9");
  });

  it("jumps by turn and to the ends", async () => {
    const m = await mount();
    await m.keys("{Home}");
    await m.keys("]");
    expect(m.flat()).toContain("6 of 9");
    await m.keys("[");
    expect(m.flat()).toContain("1 of 9");
    await m.keys("{End}");
    expect(m.flat()).toContain("9 of 9");
  });

  it("hides the kinds switched off and keeps counting from what is left", async () => {
    const m = await mount();
    await m.keys("2");
    await m.keys("{Home}");
    expect(m.flat()).not.toContain("read src/app.ts");
    expect(m.flat()).toContain("1 of 8");
    await m.keys("2");
    expect(m.flat()).toContain("read src/app.ts");
  });

  it("shows time per tool kind and the files touched in the statistics", async () => {
    const m = await mount();
    await m.keys("s");
    const frame = m.flat();
    expect(frame).toContain("Time per tool");
    expect(frame).toContain("bash 1× 3.0s");
    expect(frame).toContain("read 1× 1.2s");
    expect(frame).toContain("Files touched");
    expect(frame).toContain("src/app.ts 1 read 1 changed");
  });

  it("closes and scrolls the conversation to the selected step", async () => {
    const m = await mount();
    await m.keys("{Home}");
    await m.keys("{ArrowRight}{ArrowRight}");
    await m.keys("{Enter}");
    expect(m.revealed).toEqual(["a1"]);
    expect(m.flat()).toContain("TRANSCRIPT");
  });

  it("closes on Escape and refuses a session nobody holds", async () => {
    const m = await mount();
    await m.keys("{Escape}");
    expect(m.flat()).toContain("TRANSCRIPT");
    const refused = await m.open("nope");
    expect(refused?.ok).toBe(false);
    expect(m.flat()).toContain("TRANSCRIPT");
  });

  it("selects a step by pressing its row or its scrubber cell", async () => {
    const m = await mount({ replay: { scrubberCells: 10 } });
    await m.view.user.press(m.view.getByText(/read src/u));
    await m.settle();
    expect(m.flat()).toContain("3 of 9");
  });

  it("changes with its settings", async () => {
    const m = await mount({ replay: { showTools: false, barWidth: 0, title: "Replay" } });
    expect(m.flat()).toContain("Replay");
    expect(m.flat()).not.toContain("read src/app.ts");
    expect(m.flat()).not.toContain("━━━");
    m.config.set(configWith({ replay: { barFull: "#", barEmpty: "-", barWidth: 5 } }));
    await m.settle();
    expect(m.flat()).toContain("#####");
  });

  it("puts the detail under the list when stacked and beside it when wide", async () => {
    const wide = await mount({ replay: { layout: "side" } });
    await wide.keys("{Home}");
    expect(sideBySide(wide.view.frame())).toBe(true);
    wide.config.set(configWith({ replay: { layout: "stacked" } }));
    await wide.settle();
    expect(sideBySide(wide.view.frame())).toBe(false);
    expect(wide.flat()).toContain("Show in conversation");
  });

  it("is absent when turned off", async () => {
    const m = await mount();
    m.config.set(configWith({ replay: { enabled: false } }));
    await m.settle();
    expect(m.flat()).toContain("TRANSCRIPT");
    expect((await m.open())?.ok).toBe(false);
  });
});
