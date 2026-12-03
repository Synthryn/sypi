import { describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import type { ViewDelivery } from "../../../../../apps/sypi/src/runtime/plugin-views.ts";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import {
  blocksOf,
  columnWidths,
  glyphTones,
  isDestructive,
  lineWidth,
  newestPerView,
  primaryButtonId,
  segmentsOf,
  tableOf,
} from "../../../../../apps/sypi/src/features/plugin-views/text.ts";

const views = configWith({}).pluginViews;
const tones = glyphTones(views);

describe("a package's text lines", () => {
  it("turns a status glyph and the word after it into a chip, wherever it stands in the line", () => {
    expect(segmentsOf("Checks  ✓ success", tones)).toEqual([
      { text: "Checks" },
      { text: "✓ success", tone: "success" },
    ]);
    expect(segmentsOf("✗ failed  main  abc123", tones)).toEqual([
      { text: "✗ failed", tone: "danger" },
      { text: "main  abc123" },
    ]);
    expect(segmentsOf("no status here", tones)).toEqual([{ text: "no status here" }]);
  });

  it("keeps a short label whole in its chip and sets a sentence apart from its glyph", () => {
    expect(segmentsOf("⚠ Not ready", tones)).toEqual([{ text: "⚠ Not ready", tone: "warning" }]);
    expect(segmentsOf("● Hooks on · 0 ready", tones)).toEqual([
      { text: "● Hooks on", tone: "info" },
      { text: "· 0 ready" },
    ]);
    expect(segmentsOf("⚠ No speech program found. Install one.", tones)).toEqual([
      { text: "⚠", tone: "warning" },
      { text: "No speech program found. Install one." },
    ]);
  });

  it("takes the glyphs and their tones from the settings", () => {
    const custom = glyphTones(configWith({ pluginViews: { successGlyphs: "+" } }).pluginViews);
    expect(segmentsOf("+ ok", custom)).toEqual([{ text: "+ ok", tone: "success" }]);
    expect(segmentsOf("✓ ok", custom)).toEqual([{ text: "✓ ok" }]);
  });
});

describe("tables of text", () => {
  it("reads lines of equally many columns as a table and refuses ragged or multi-line text", () => {
    expect(tableOf(["M  src/a.ts  +3 −1", "A  src/b.ts  +10 −0"])).toEqual([
      ["M", "src/a.ts", "+3 −1"],
      ["A", "src/b.ts", "+10 −0"],
    ]);
    expect(tableOf(["a · b", "c · d · e"])).toBeUndefined();
    expect(tableOf(["a  b\nc  d", "e  f"])).toBeUndefined();
    expect(tableOf(["one line only  here"])).toBeUndefined();
    // A lone status line of middle dots is a sentence, not a table.
    expect(tableOf(["main · 2 ahead · clean"])).toBeUndefined();
    expect(tableOf(["2  ✗ error  TS2322 Type"])).toEqual([["2", "✗ error", "TS2322 Type"]]);
  });

  it("sizes each column to its longest cell, up to a cap", () => {
    expect(
      columnWidths(
        [
          ["ab", "x"],
          ["abcd", "yy"],
        ],
        ["h", "head"],
      ),
    ).toEqual([4, 4]);
    expect(columnWidths([["x".repeat(80)]], [], 10)).toEqual([10]);
  });

  it("sizes a status-chip cell to the chip it is drawn as, so the next column keeps its gap", () => {
    expect(lineWidth("✗ error", tones)).toBe(9);
    expect(lineWidth("plain text", tones)).toBe(10);
    expect(columnWidths([["✗ error"], ["ok"]], [], 36, (c) => lineWidth(c, tones))).toEqual([9]);
  });
});

describe("destructive buttons", () => {
  it("are recognised by the first word of the label and the settings' word list", () => {
    expect(isDestructive("Delete branch", views)).toBe(true);
    expect(isDestructive("Commit", views)).toBe(false);
    const custom = configWith({
      pluginViews: { destructiveWords: "commit" },
    }).pluginViews;
    expect(isDestructive("Commit", custom)).toBe(true);
  });
});

describe("fenced code in a package's text", () => {
  it("splits plain lines from code, with its language and first line number", () => {
    expect(blocksOf("src/a.ts\n```ts 5\nconst a = 1;\nconst b = 2;\n```\nmore")).toEqual([
      { code: false, text: "src/a.ts" },
      {
        code: true,
        text: "const a = 1;\nconst b = 2;",
        language: "ts",
        firstLine: 5,
      },
      { code: false, text: "more" },
    ]);
    expect(blocksOf("```\nx")).toEqual([
      { code: true, text: "x", language: "", firstLine: undefined },
    ]);
    expect(blocksOf("no fences")).toEqual([{ code: false, text: "no fences" }]);
  });
});

const btn = (nodeId: string): PublicClientNode => ({
  kind: "button",
  nodeId,
  label: nodeId,
});
const group = (nodeId: string, ...children: PublicClientNode[]): PublicClientNode => ({
  kind: "group",
  nodeId,
  label: nodeId,
  children,
});

describe("the primary button of a view", () => {
  it("is the first button of the only run, even inside a nested section", () => {
    const root = group(
      "root",
      { kind: "text", nodeId: "t", text: "hello" },
      group("draft", { kind: "text", nodeId: "n", text: "note" }, btn("apply"), btn("again")),
    );
    expect(primaryButtonId(root)).toBe("apply");
  });

  it("skips looking-around buttons for the first affirmative one", () => {
    const root = group("root", btn("Refresh"), btn("Connect"));
    expect(primaryButtonId(root)).toBe("Connect");
    expect(primaryButtonId(group("root", btn("Refresh"), btn("Open")))).toBeUndefined();
  });

  it("is none when buttons repeat in several runs (row actions)", () => {
    const root = group(
      "root",
      btn("a"),
      { kind: "text", nodeId: "payload:x", text: "x" },
      btn("b"),
      { kind: "text", nodeId: "t", text: "row" },
      btn("c"),
    );
    expect(primaryButtonId(root)).toBeUndefined();
  });

  it("is the affirmative half of a staged request, among other runs", () => {
    const staged = group(
      "write",
      { kind: "text", nodeId: "t", text: "Post it?" },
      btn("Post"),
      btn("Discard"),
    );
    const root = group(
      "root",
      staged,
      btn("a"),
      { kind: "text", nodeId: "x", text: "row" },
      btn("b"),
    );
    expect(primaryButtonId(root)).toBe("Post");
    const two = group("root", staged, group("write2", btn("Send"), btn("Discard")), btn("c"));
    expect(primaryButtonId(two)).toBeUndefined();
  });

  it("is none for a view with no button", () => {
    expect(
      primaryButtonId(group("root", { kind: "text", nodeId: "t", text: "hi" })),
    ).toBeUndefined();
  });
});

const delivery = (deliveryId: string, text: string) =>
  ({
    deliveryId,
    binding: undefined,
    delivery: {
      kind: "panel",
      view: {
        scope: { pluginId: "goal", viewId: "progress" },
        root: { kind: "text", nodeId: "t", text },
      },
    },
  }) as unknown as ViewDelivery;

describe("a view a package published blank", () => {
  it("shows nothing, and a blank newest publication withdraws the earlier one", () => {
    expect(newestPerView([delivery("a", "  \n")])).toEqual([]);
    expect(newestPerView([delivery("a", "Goal: x"), delivery("b", "")])).toEqual([]);
    expect(
      newestPerView([delivery("a", ""), delivery("b", "Goal: x")]).map((d) => d.deliveryId),
    ).toEqual(["b"]);
  });
});
