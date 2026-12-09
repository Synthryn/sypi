import { afterEach, expect, it } from "vitest";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const call = (output: string) => [
  { id: "c1", name: "mcp__plane__note", input: "{}", output, ok: true },
];
const open = { tools: { collapsedMcp: false } };

it("draws a plain-text MCP result as Markdown when mcp.renderMarkdownResults is on", async () => {
  const m = await mount(call("# Notes\n\n**bold** item"), open);
  expect(m.view.frame()).toContain("Notes");
  expect(m.view.frame()).not.toContain("# Notes");
  expect(m.view.frame()).not.toContain("**bold**");
});

it("keeps the text as written when it is off", async () => {
  const m = await mount(call("# Notes\n\n**bold** item"), {
    ...open,
    mcp: { renderMarkdownResults: false },
  });
  expect(m.view.frame()).toContain("# Notes");
});

it("never draws a JSON result as Markdown", async () => {
  const m = await mount(call('{"a":"**x**"}'), open);
  expect(m.view.frame()).toContain("**x**");
});
