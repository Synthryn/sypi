import { afterEach, describe, expect, it } from "vitest";
import { undrawable } from "../../../../apps/sypi/src/features/images/view.tsx";
import { signInId } from "../../../../apps/sypi/src/features/models/model.ts";
import { splitLong } from "../../../../apps/sypi/src/features/transcript/blocks.tsx";
import {
  alternateSignIns,
  catalogueProviders,
} from "../../../../apps/sypi/src/runtime/models-catalogue.ts";
import { providerCatalogue } from "../../../../packages/runtime/src/service/provider-accounts.ts";
import { configWith } from "./testing.tsx";
import { mount, unmountCards } from "./tool-cards/harness.tsx";

afterEach(unmountCards);

describe("known causes of exits", () => {
  it("gives every sign-in of the full registry its own id", () => {
    const ids = [...catalogueProviders(providerCatalogue(), () => []), ...alternateSignIns()].map(
      signInId,
    );
    expect(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);
  });

  it("does not draw a full-screen screenshot's pixels", () => {
    const shot = { name: "s.png", mimeType: "image/png", data: "", bytes: 1000 } as const;
    expect(undrawable({ ...shot, width: 2880, height: 1800 }, configWith({}).images)).toBeDefined();
    expect(
      undrawable({ ...shot, width: 1280, height: 800 }, configWith({}).images),
    ).toBeUndefined();
  });

  it("breaks a line longer than one text element may hold, and leaves code fences alone", () => {
    const long = "word ".repeat(20_000).trim();
    const split = splitLong(long);
    expect(Math.max(...split.split("\n").map((line) => line.length))).toBeLessThanOrEqual(8 * 1024);
    expect(split.replaceAll("\n\n", " ")).toBe(long);
    const fence = `\`\`\`\n${long}\n\`\`\``;
    expect(splitLong(fence)).toBe(fence);
  });

  it("draws coloured command output", async () => {
    const output = {
      command: "ls",
      exitCode: 0,
      stdout: "\u001b[31mred\u001b[0m and \u001b[32mgreen\u001b[0m\n",
    };
    const m = await mount(
      [{ id: "c1", name: "ssh_exec", input: "{}", output: JSON.stringify(output), ok: true }],
      { tools: { collapsedOther: false } },
    );
    expect(m.view.frame()).toMatch(/red\s*and\s*green/u);
    expect(m.view.frame()).not.toContain("x1b[31m");
  });
});
