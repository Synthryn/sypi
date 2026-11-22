import { afterEach, describe, expect, it } from "vitest";
import { copySink } from "../tool-cards/copy.ts";
import { mountFeature } from "../testing.tsx";
import { transcriptFeature } from "./index.ts";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const ANSWER = [
  "## Plan",
  "",
  "Use **bold** and `inline` code.",
  "",
  "- first item",
  "- second item",
  "",
  "| name | size |",
  "| ---- | ---- |",
  "| alpha | 12 |",
  "| beta | 345 |",
  "",
  "```ts",
  "const n: number = 1;",
  "export default n;",
  "```",
].join("\n");

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const t = await mountFeature(transcriptFeature, ["transcript"], { settings });
  mounted = t;
  t.client.switchSession("s1");
  t.emit(
    { sessionId: "s1", seq: 1, type: "message.started", messageId: "a1", role: "assistant" },
    { sessionId: "s1", seq: 2, type: "block.delta", messageId: "a1", blockId: "b1", text: ANSWER },
  );
  await t.settle();
  return t;
}

const gutter = (frame: string) =>
  frame.split("\n").find((line) => line.includes("export default n;")) ?? "";

describe("assistant markdown", () => {
  it("renders headings, emphasis, lists, tables and fenced code instead of the raw syntax", async () => {
    const t = await mount();
    const frame = t.view.frame();
    for (const text of ["Plan", "bold", "inline", "first item", "second item", "alpha", "345"]) {
      expect(frame).toContain(text);
    }
    expect(frame).not.toContain("**");
    expect(frame).not.toContain("## ");
    expect(frame).not.toContain("```");
    expect(frame).not.toContain("| ----");
    expect(frame).toContain("const n: number = 1;");
    expect(frame).toContain("export default n;");
  });

  it("draws code blocks through the code view, whose line numbers are a setting", async () => {
    const plain = await mount({ transcript: { codeLineNumbers: false } });
    const without = plain.view.frame();
    await plain.view.unmount();
    const numbered = await mount({ transcript: { codeLineNumbers: true } });
    expect(gutter(numbered.view.frame())).toMatch(/\b2\b.*export default n;/u);
    expect(gutter(without)).not.toMatch(/\b2\b.*export default n;/u);
  });

  it("copies one exact fenced block from its button, named by a setting, and hides it when empty", async () => {
    const copied: string[] = [];
    copySink.current = (text) => void copied.push(text);
    try {
      const t = await mount({ copy: { code: "yank {language} #{n}" } });
      await t.view.user.press(t.view.getByRole("button", { name: "yank ts #1" }));
      expect(copied).toEqual(["const n: number = 1;\nexport default n;"]);
      await t.view.unmount();
      const hidden = await mount({ copy: { code: "" } });
      expect(hidden.view.queryByRole("button", { name: /yank|copy/u })).toBeNull();
    } finally {
      copySink.current = undefined;
    }
  });
});
