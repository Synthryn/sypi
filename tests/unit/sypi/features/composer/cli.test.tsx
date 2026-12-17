import { afterEach, describe, expect, it } from "vitest";
import { composerFeature } from "../../../../../apps/sypi/src/features/composer/index.ts";
import { mountShell } from "../../shell/testing.tsx";

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

describe("minimal composer", () => {
  it("is a bare prompt row with its key hint on the same row and no buttons", async () => {
    mounted = await mountShell(
      [composerFeature],
      { ui: { mode: "minimal" } },
      { columns: 100, rows: 30 },
    );
    await mounted.settle();
    const frame = mounted.view.frame();
    const row = frame.split("\n").find((line) => line.includes("Message"));
    expect(row?.trimStart().startsWith("\u276f")).toBe(true);
    expect(row).toContain("enter send");
    expect(frame).not.toContain("Send ");
    expect(frame).not.toContain("Attach");
  });

  it("lists slash commands under the prompt as you type", async () => {
    mounted = await mountShell(
      [composerFeature],
      { ui: { mode: "minimal" } },
      { columns: 100, rows: 30 },
    );
    await mounted.settle();
    await mounted.view.user.keyboard("/");
    await mounted.settle();
    const lines = mounted.view.frame().split("\n");
    const prompt = lines.findIndex((line) => line.includes("\u276f"));
    const item = lines.findIndex((line) => line.includes("/theme"));
    expect(prompt).toBeGreaterThanOrEqual(0);
    expect(item).toBeGreaterThan(prompt);
  });

  it("draws the composer.marker setting, none included", async () => {
    mounted = await mountShell(
      [composerFeature],
      { ui: { mode: "minimal" }, composer: { marker: "none" } },
      { columns: 100, rows: 30 },
    );
    await mounted.settle();
    const row = mounted.view
      .frame()
      .split("\n")
      .find((line) => line.includes("Message"));
    expect(row?.trimStart().startsWith("Message")).toBe(true);
  });
});
