import { describe, expect, it } from "vitest";
import { mount } from "../composer/harness.tsx";
import { keyPresetsFeature } from "../../../../../apps/sypi/src/features/key-presets/index.ts";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";

async function open(keys: Record<string, unknown> = {}, vim: Record<string, unknown> = {}) {
  const m = await mount({ keys: { preset: "vim", ...keys }, vim });
  keyPresetsFeature.install(m.context);
  await m.view.user.keyboard("one two three");
  await m.view.user.keyboard("{Escape}");
  expect(m.context.app.get().vimNormal).toBe(true);
  return m;
}

describe("vim draft editing", () => {
  it("x cuts the character under the caret and p puts it back", async () => {
    const m = await open();
    await m.view.user.keyboard("x");
    expect(m.view.frame()).toContain("one two thre");
    expect(m.view.frame()).not.toContain("one two three");
    await m.view.user.keyboard("p");
    expect(m.view.frame()).toContain("one two three");
  });

  it("shows the typed prefix of an unfinished command, hides it when asked, and Esc drops it", async () => {
    const m = await open();
    await m.view.user.keyboard("2d");
    expect(m.view.frame()).toContain("2d");
    await m.view.user.keyboard("{Escape}");
    expect(m.view.frame()).not.toContain("2d");
    const quiet = await open({}, { pendingHint: false });
    await quiet.view.user.keyboard("3d");
    expect(quiet.view.frame()).not.toContain("3d");
  });

  it("yanks to the system clipboard only when vim.yankToClipboard is on", async () => {
    const copied: string[] = [];
    copySink.current = (text) => void copied.push(text);
    try {
      const off = await open();
      await off.view.user.keyboard("Y");
      expect(copied).toEqual([]);
      const on = await open({}, { yankToClipboard: true });
      await on.view.user.keyboard("Y");
      expect(copied).toEqual(["one two three"]);
    } finally {
      copySink.current = undefined;
    }
  });
});
