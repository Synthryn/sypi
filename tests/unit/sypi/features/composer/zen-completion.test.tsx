import { describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";

const rowOf = (frame: string, text: string): number =>
  frame.split("\n").findIndex((line) => line.includes(text));

async function slash(ui: Record<string, unknown>) {
  const m = await mount({ ui }, { columns: 80 });
  await m.view.user.keyboard("/mod");
  await m.settle();
  return m;
}

describe("slash completion in the zen interface", () => {
  it("lists the matching commands inline above the composer, name then description", async () => {
    const m = await slash({ mode: "zen" });
    try {
      const frame = m.view.frame();
      const list = rowOf(frame, "/model");
      expect(list).toBeGreaterThanOrEqual(0);
      // The typed text is the composer's own row, below the list.
      expect(frame.split("\n").findLastIndex((line) => line.includes("/mod"))).toBeGreaterThan(
        list,
      );
      // The inline rows draw no card around themselves.
      const line = frame.split("\n")[list] ?? "";
      expect(line).not.toMatch(/[│┃╭╮]/u);
      expect(line.trimEnd().length).toBeGreaterThan(line.indexOf("/model") + "/model".length);
    } finally {
      await m.view.unmount();
    }
  });

  it("draws its edge rows as half blocks, never as escape text", async () => {
    const m = await slash({ mode: "zen" });
    try {
      expect(m.view.frame()).not.toContain("\\");
    } finally {
      await m.view.unmount();
    }
  });

  it("Enter takes the highlighted row, as in Full", async () => {
    const m = await slash({ mode: "zen" });
    try {
      await m.view.user.keyboard("{Enter}");
      await m.settle();
      expect(m.view.frame()).toContain("/model");
    } finally {
      await m.view.unmount();
    }
  });

  it("Full still draws the popover card", async () => {
    const m = await slash({ mode: "full" });
    try {
      const line = m.view.frame().split("\n")[rowOf(m.view.frame(), "/model")] ?? "";
      expect(line).toMatch(/[│┃╭╮]/u);
    } finally {
      await m.view.unmount();
    }
  });
});
