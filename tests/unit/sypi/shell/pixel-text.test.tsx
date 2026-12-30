import { afterEach, describe, expect, it, vi } from "vitest";
import { terminalOptions } from "../../../../apps/sypi/src/bindings-key.ts";
import { composerFeature } from "../../../../apps/sypi/src/features/composer/index.ts";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { mountShell } from "./testing.tsx";

vi.mock("../../../../apps/sypi/src/shell/graphics.tsx", async (original) => ({
  ...(await original<object>()),
  useGraphics: () => true,
}));

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

/** The rows between the Sessions heading and the first session, and whether Send names its key in words. */
async function drawn(textFont: string) {
  const t = await mountShell(
    [composerFeature, sidebarsFeature],
    { environment: { textFont } },
    { columns: 160, rows: 40, renderer: "kitty" },
  );
  mounted = t;
  t.client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "Refactor shell" });
  t.client.flush();
  t.client.switchSession("s1");
  await eventually(async () => {
    await t.settle();
    expect(t.view.frame()).toContain("Refactor shell");
  });
  const lines = t.view.frame().split("\n");
  const row = (text: string) => lines.findIndex((line) => line.includes(text));
  return {
    under: row("Refactor shell") - row("Sessions"),
    // The key cap's faint fill (2.308) draws half cells round the word.
    words: /Send\s+▐?Enter/u.test(t.view.frame()),
  };
}

describe("environment.textFont", () => {
  it("asks the engine for pixel text only when set to proportional", () => {
    expect(terminalOptions(testConfig()).text).toBe("terminal");
    expect(terminalOptions(testConfig({ environment: { textFont: "proportional" } })).text).toBe(
      "pixel",
    );
  });

  it("spells the Send key with proportional text, under the same spaced sidebar heading", async () => {
    const plain = await drawn("terminal");
    await mounted?.stop();
    const sans = await drawn("proportional");
    expect(plain.words).toBe(false);
    expect(sans).toEqual({ under: plain.under, words: true });
  });
});
