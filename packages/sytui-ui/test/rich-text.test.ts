import { renderElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  MAX_RICH_TEXT_LENGTH,
  MAX_RICH_TEXT_RUNS,
  RichText,
  type UIElement,
  type RichTextRun,
} from "../src/index.ts";
import { MAX_RICH_TEXT_SEMANTIC_VALUE } from "../src/rich-text.ts";

function textOf(element: UIElement): string {
  const own = element.props.text;
  return (typeof own === "string" ? own : "") + element.children.map(textOf).join("");
}

function renderAt(element: UIElement) {
  const result = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 40, rows: 4 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("RichText", () => {
  it("composes styled runs on the canonical document surface", () => {
    const runs: readonly RichTextRun[] = [
      { text: "status: ", className: "fg-muted" },
      { text: "ready", className: "fg-success bold" },
      { text: " · 42ms", tone: "accent" },
    ];
    const element = RichText({ label: "build status", runs });

    expect(textOf(element)).toBe("status: ready · 42ms");
    expect(element.props).toMatchObject({
      semantics: { role: "document", name: "build status", value: "status: ready · 42ms" },
      style: { layout: { direction: "row", overflow: "clip" } },
    });
    expect(element.children[1]?.props).toMatchObject({ className: "fg-success bold" });

    const rendered = renderAt(element);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "document")).toBe(true);
    expect(rendered.cellFrame.columns).toBe(40);
  });

  it("rejects unbounded run collections before scene projection", () => {
    const tooManyRuns = Array.from({ length: MAX_RICH_TEXT_RUNS + 1 }, () => ({ text: "x" }));
    expect(() => RichText({ runs: tooManyRuns })).toThrow(/at most 512 runs/u);

    const tooMuchText = [{ text: "x".repeat(MAX_RICH_TEXT_LENGTH + 1) }];
    expect(() => RichText({ runs: tooMuchText })).toThrow(/UTF-16 code units/u);
  });

  it("keeps the accessible value bounded while preserving styled run text", () => {
    const element = RichText({
      label: "   ",
      runs: [{ text: "😀".repeat(MAX_RICH_TEXT_SEMANTIC_VALUE) }],
    });
    expect(element.props.label).toBe("rich text");
    expect(element.props.semantics).toMatchObject({
      value: "😀".repeat(MAX_RICH_TEXT_SEMANTIC_VALUE).slice(0, MAX_RICH_TEXT_SEMANTIC_VALUE),
    });
    const rendered = renderAt(element);
    expect(rendered.cellFrame.columns).toBe(40);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "document")).toBe(true);
  });
});
