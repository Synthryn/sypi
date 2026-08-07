/**
 * sypi-editor tests — the pure box renderer (rounded frame, prompt prefix,
 * interior bg, autocomplete placement, width safety), palette resolution, the
 * feature-detect wiring (both APIs present / each absent), and the end-to-end
 * degrade path through the harness (a host without the surface no-ops with a
 * diagnostic, and only in an interactive TUI).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { visibleWidth } from "@synthryn/sypi-tui";
import { createHarness } from "../../../../test/harness.ts";
import { type BoxPalette, PROMPT, renderBox, resolvePalette, textWidthFor } from "./editor.ts";
import { DIAGNOSTIC, type EditorUi, installBoxedEditor } from "./index.ts";

/** A plain, un-colored palette so assertions can read the box glyphs directly. */
const plainPalette: BoxPalette = {
  frame: (s) => s,
  prefix: (s) => s,
  panelBg: "",
};

/** Base-editor render output: [topRule, ...content, bottomRule, ...autocomplete]. */
function fakeSuperLines(width: number, content: string[], auto: string[] = []): string[] {
  return ["─".repeat(width), ...content, "─".repeat(width), ...auto];
}

describe("import map", () => {
  it("takes the host surface through the extension SDK and tui only", () => {
    const source =
      readFileSync(new URL("./index.ts", import.meta.url), "utf8") +
      readFileSync(new URL("./editor.ts", import.meta.url), "utf8");
    expect(source).toContain('from "@synthryn/sypi-coding-agent/extension-api"');
    expect(source).not.toContain('from "@synthryn/sypi-coding-agent"');
    expect(source).not.toContain("../../core/");
  });
});

describe("renderBox", () => {
  it("wraps content in a rounded box with a prompt prefix", () => {
    const width = 30;
    const lines = renderBox(
      fakeSuperLines(textWidthFor(width, PROMPT), ["hello"]),
      width,
      plainPalette,
      PROMPT,
    );

    expect(lines[0]?.startsWith("╭")).toBe(true);
    expect(lines[0]?.endsWith("╮")).toBe(true);
    expect(lines.at(-1)?.startsWith("╰")).toBe(true);
    expect(lines.at(-1)?.endsWith("╯")).toBe(true);

    const body = lines[1] ?? "";
    expect(body.startsWith("│")).toBe(true);
    expect(body.endsWith("│")).toBe(true);
    expect(body).toContain(PROMPT.trim());
    expect(body).toContain("hello");
  });

  it("never exceeds the given width (renderer crash-safety)", () => {
    const width = 24;
    const long = "x".repeat(200);
    const lines = renderBox(
      fakeSuperLines(textWidthFor(width, PROMPT), [long]),
      width,
      plainPalette,
      PROMPT,
    );
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
  });

  it("renders a box even with no content, showing just the prompt", () => {
    const width = 20;
    const lines = renderBox(
      fakeSuperLines(textWidthFor(width, PROMPT), []),
      width,
      plainPalette,
      PROMPT,
    );
    expect(lines.length).toBe(3); // top, prompt row, bottom
    expect(lines[1]).toContain(PROMPT.trim());
  });

  it("continuation rows are indented by the prompt width, not re-prefixed", () => {
    const width = 30;
    const lines = renderBox(
      fakeSuperLines(textWidthFor(width, PROMPT), ["first", "second"]),
      width,
      plainPalette,
      PROMPT,
    );
    expect(lines[1]).toContain(PROMPT.trim());
    // The second content row must not carry the prompt glyph.
    expect(lines[2]?.includes("›")).toBe(false);
    expect(lines[2]).toContain("second");
  });

  it("places autocomplete rows below the closed box", () => {
    const width = 30;
    const lines = renderBox(
      fakeSuperLines(textWidthFor(width, PROMPT), ["q"], ["suggestion-a", "suggestion-b"]),
      width,
      plainPalette,
      PROMPT,
    );
    const botIdx = lines.findIndex((l) => l.startsWith("╰"));
    expect(botIdx).toBeGreaterThan(0);
    const below = lines.slice(botIdx + 1).join("\n");
    expect(below).toContain("suggestion-a");
    expect(below).toContain("suggestion-b");
  });

  it("arms the interior background across the row when a bg is set", () => {
    const bg = "\x1b[48;2;20;20;20m";
    const width = 20;
    const lines = renderBox(
      fakeSuperLines(textWidthFor(width, PROMPT), ["hi"]),
      width,
      { ...plainPalette, panelBg: bg },
      PROMPT,
    );
    expect(lines[1]).toContain(bg);
  });
});

const border = (s: string): string => `[b]${s}`;

describe("resolvePalette", () => {
  it("falls back to the border color and a bare bg with no theme", () => {
    const p = resolvePalette(undefined, border);
    expect(p.frame("─")).toBe("[b]─");
    expect(p.prefix("›")).toBe("[b]›"); // no theme → prefix uses border
    expect(p.panelBg).toBe("");
  });

  it("uses theme accent for the prefix and the userMessageBg for the interior", () => {
    const theme = {
      fg: (_key: string, text: string): string => `[fg]${text}`,
      getBgAnsi: (_key: string): string => "\x1b[48;2;1;2;3m",
    };
    const p = resolvePalette(theme as never, border);
    expect(p.prefix("›")).toBe("[fg]›");
    expect(p.panelBg).toBe("\x1b[48;2;1;2;3m");
    expect(p.frame("│")).toBe("[b]│"); // border still from the EditorTheme
  });

  it("degrades to the border color when theme.fg throws", () => {
    const theme = {
      fg: (): string => {
        throw new Error("unknown color key");
      },
      getBgAnsi: (): string => {
        throw new Error("unknown bg key");
      },
    };
    const p = resolvePalette(theme as never, border);
    expect(p.prefix("›")).toBe("[b]›");
    expect(p.panelBg).toBe("");
  });
});

/** Minimal stand-in for the host's `CustomEditor` (render, implicit 3-arg ctor). */
class FakeCustomEditor {
  render(width: number): string[] {
    return fakeSuperLines(width, ["typed text"], ["auto-1"]);
  }
}

function fakeEditorTheme(): unknown {
  return { borderColor: (s: string) => s, selectList: {} };
}

describe("installBoxedEditor", () => {
  it("keeps its terminal diagnostic independent of the inherited host name", () => {
    expect(DIAGNOSTIC).toBe(
      "sypi-editor: this host build lacks setEditorComponent/CustomEditor — boxed input disabled.",
    );
    expect(DIAGNOSTIC).not.toMatch(/\bpi\b/iu);
  });

  it("installs a factory when both APIs are present and it renders a box", () => {
    let captured: unknown;
    const ui: EditorUi = {
      setEditorComponent: (f) => {
        captured = f;
      },
      notify: () => {},
      theme: undefined,
    };

    const installed = installBoxedEditor(ui, FakeCustomEditor as unknown);
    expect(installed).toBe(true);
    expect(typeof captured).toBe("function");

    const factory = captured as (
      t: unknown,
      th: unknown,
      kb: unknown,
    ) => { render(w: number): string[] };
    const editor = factory({}, fakeEditorTheme(), {});
    const lines = editor.render(30);
    expect(lines[0]?.startsWith("╭")).toBe(true);
    expect(lines.some((l) => l.includes("typed text"))).toBe(true);
    expect(lines.some((l) => l.includes("auto-1"))).toBe(true);
  });

  it("no-ops with a warning when setEditorComponent is missing", () => {
    const notes: Array<{ msg: string; level: string | undefined }> = [];
    const ui: EditorUi = {
      notify: (msg, level) => notes.push({ msg, level }),
    };
    const installed = installBoxedEditor(ui, FakeCustomEditor as unknown);
    expect(installed).toBe(false);
    expect(notes).toEqual([{ msg: DIAGNOSTIC, level: "warning" }]);
  });

  it("no-ops with a warning when the CustomEditor class is absent", () => {
    const notes: string[] = [];
    const ui: EditorUi = {
      setEditorComponent: () => {
        throw new Error("must not be called");
      },
      notify: (msg) => notes.push(msg),
    };
    const installed = installBoxedEditor(ui, undefined);
    expect(installed).toBe(false);
    expect(notes).toEqual([DIAGNOSTIC]);
  });
});

describe("session wiring", () => {
  it("emits the diagnostic when an interactive host lacks the surface", async () => {
    const h = createHarness();
    const mod = await import("./index.ts");
    await h.load(mod.default);
    await h.emit("session_start", {});
    // The harness ctx.ui exposes neither setEditorComponent nor CustomEditor.
    expect(h.notifications).toContainEqual({ message: DIAGNOSTIC, level: "warning" });
  });

  it("stays silent in a non-interactive (json) session", async () => {
    const h = createHarness();
    h.mode = "json";
    const mod = await import("./index.ts");
    await h.load(mod.default);
    await h.emit("session_start", {});
    expect(h.notifications).toEqual([]);
  });
});
