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
import { createDoublePasteHandler, type PasteEditor } from "./double-paste.ts";
import { type BoxPalette, PROMPT, renderBox, resolvePalette, textWidthFor } from "./editor.ts";
import {
  DIAGNOSTIC,
  type DoublePasteUi,
  type EditorUi,
  installBoxedEditor,
  installDoublePaste,
} from "./index.ts";
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  isLongPaste,
  normalizePastedText,
} from "./paste.ts";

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

const longPaste = (prefix = "line"): string =>
  Array.from({ length: 11 }, (_, index) => `${prefix} ${index + 1}`).join("\n");

describe("paste classification", () => {
  it("normalizes terminal whitespace and strips C0 controls", () => {
    expect(normalizePastedText("a\r\nb\rc\td\u0000\u0008\u000b\u000c\u000e\u001f\n\u007f😀")).toBe(
      "a\nb\nc    d\n\u007f😀",
    );
  });

  it("detects long pastes at the exact line and character boundaries", () => {
    expect(isLongPaste(`${"x\n".repeat(9)}x`)).toBe(false);
    expect(isLongPaste(`${"x\n".repeat(10)}x`)).toBe(true);
    expect(isLongPaste("x".repeat(1_000))).toBe(false);
    expect(isLongPaste("x".repeat(1_001))).toBe(true);
  });
});

const bracketedPaste = (text: string): string =>
  `${BRACKETED_PASTE_START}${text}${BRACKETED_PASTE_END}`;

class FakePasteEditor implements PasteEditor {
  text = "";
  setCalls: string[] = [];
  failSet = false;

  getEditorText(): string {
    return this.text;
  }

  setEditorText(text: string): void {
    if (this.failSet) throw new Error("set failed");
    this.text = text;
    this.setCalls.push(text);
  }

  acceptPaste(text: string): void {
    this.text += normalizePastedText(text);
  }

  acceptTerminalInput(data: string): void {
    let remaining = data;
    while (remaining !== "") {
      const start = remaining.indexOf(BRACKETED_PASTE_START);
      if (start === -1) {
        this.text += remaining;
        return;
      }
      this.text += remaining.slice(0, start);
      const bodyStart = start + BRACKETED_PASTE_START.length;
      const end = remaining.indexOf(BRACKETED_PASTE_END, bodyStart);
      if (end === -1) throw new Error("incomplete bracketed paste reached the editor");
      this.acceptPaste(remaining.slice(bodyStart, end));
      remaining = remaining.slice(end + BRACKETED_PASTE_END.length);
    }
  }
}

function doublePasteHarness(): {
  readonly editor: FakePasteEditor;
  readonly deliver: (text: string) => { readonly consume?: boolean } | undefined;
  readonly deliverTerminal: (
    data: string,
  ) => { readonly consume?: boolean; readonly data?: string } | undefined;
  readonly advance: (milliseconds: number) => void;
  readonly warnings: string[];
} {
  const editor = new FakePasteEditor();
  const scheduled: Array<() => void> = [];
  const warnings: string[] = [];
  let timestamp = 1_000;
  const handler = createDoublePasteHandler(editor, {
    now: () => timestamp,
    scheduleAfterInput: (callback) => scheduled.push(callback),
    warn: (message) => warnings.push(message),
  });
  const flush = (): void => {
    while (scheduled.length > 0) scheduled.shift()?.();
  };
  const deliverTerminal = (
    data: string,
  ): { readonly consume?: boolean; readonly data?: string } | undefined => {
    const result = handler(data);
    if (!result?.consume) editor.acceptTerminalInput(result?.data ?? data);
    flush();
    return result;
  };
  const deliver = (text: string): { readonly consume?: boolean } | undefined =>
    deliverTerminal(bracketedPaste(text));
  return {
    editor,
    deliver,
    deliverTerminal,
    advance: (milliseconds) => {
      timestamp += milliseconds;
    },
    warnings,
  };
}

describe("double paste expansion", () => {
  it("passes the first long paste and consumes the identical second paste", () => {
    const { deliver, editor } = doublePasteHarness();
    const text = longPaste();

    expect(deliver(text)).toBeUndefined();
    expect(deliver(text)).toEqual({ consume: true });
    expect(editor.text).toBe(text);
    expect(editor.setCalls).toEqual([text]);
  });

  it("passes short, changed, and expired pastes through normally", () => {
    const first = longPaste("first");
    const second = longPaste("second");
    const changed = doublePasteHarness();
    expect(changed.deliver(first)).toBeUndefined();
    changed.editor.text += " edited";
    expect(changed.deliver(first)).toBeUndefined();
    expect(changed.editor.setCalls).toEqual([]);

    const expired = doublePasteHarness();
    expect(expired.deliver(first)).toBeUndefined();
    expired.advance(3_001);
    expect(expired.deliver(first)).toBeUndefined();
    expect(expired.editor.setCalls).toEqual([]);

    const different = doublePasteHarness();
    expect(different.deliver("short")).toBeUndefined();
    expect(different.deliver(first)).toBeUndefined();
    expect(different.deliver(second)).toBeUndefined();
    expect(different.editor.setCalls).toEqual([]);
  });

  it("frames a double paste split across terminal callbacks", () => {
    const { deliverTerminal, editor } = doublePasteHarness();
    const text = longPaste();
    const frame = bracketedPaste(text);
    const chunks = [frame.slice(0, 3), frame.slice(3, 19), frame.slice(19, -4), frame.slice(-4)];

    expect(chunks.slice(0, -1).map(deliverTerminal)).toEqual([
      { consume: true },
      { consume: true },
      { consume: true },
    ]);
    expect(deliverTerminal(chunks.at(-1) ?? "")).toEqual({ data: frame });
    expect(editor.text).toBe(text);

    expect(chunks.map(deliverTerminal)).toEqual([
      { consume: true },
      { consume: true },
      { consume: true },
      { consume: true },
    ]);
    expect(editor.text).toBe(text);
    expect(editor.setCalls).toEqual([text]);
  });

  it("preserves ordinary input adjacent to framed paste data", () => {
    const { deliver, deliverTerminal, editor } = doublePasteHarness();
    const text = longPaste();
    const data = `before ${bracketedPaste(text)} after`;

    expect(deliverTerminal(data)).toBeUndefined();
    expect(editor.text).toBe(`before ${text} after`);
    expect(deliver(text)).toEqual({ consume: true });
    expect(editor.text).toBe(`before ${text} after`);
  });

  it("handles two adjacent paste frames coalesced into one callback", () => {
    const { deliverTerminal, editor } = doublePasteHarness();
    const text = longPaste();
    const frame = bracketedPaste(text);

    expect(deliverTerminal(frame + frame)).toEqual({ data: frame });
    expect(editor.text).toBe(text);
    expect(editor.setCalls).toEqual([text]);
  });

  it("passes ordinary input and partial-marker lookalikes through unchanged", () => {
    const { deliverTerminal, editor } = doublePasteHarness();

    expect(deliverTerminal("ordinary input")).toBeUndefined();
    expect(deliverTerminal("\x1b[20")).toEqual({ consume: true });
    expect(deliverTerminal("x tail")).toEqual({ data: "\x1b[20x tail" });
    expect(editor.text).toBe("ordinary input\x1b[20x tail");
  });

  it("fails open and warns once when the expansion write fails", () => {
    const { deliver, editor, warnings } = doublePasteHarness();
    const text = longPaste();
    expect(deliver(text)).toBeUndefined();
    editor.failSet = true;

    expect(deliver(text)).toBeUndefined();
    expect(warnings).toEqual([
      "sypi-editor: could not expand pasted text, normal paste behavior preserved",
    ]);
    expect(editor.text).toBe(`${text}${text}`);
  });
});

describe("double paste wiring", () => {
  it("registers only when the raw terminal and editor seams exist", () => {
    let captured:
      | ((data: string) => { readonly consume?: boolean; readonly data?: string } | undefined)
      | undefined;
    let unsubscribed = false;
    const ui: DoublePasteUi = {
      onTerminalInput: (handler) => {
        captured = handler;
        return () => {
          unsubscribed = true;
        };
      },
      getEditorText: () => "",
      setEditorText: () => {},
    };

    const unsubscribe = installDoublePaste(ui);
    expect(captured).toEqual(expect.any(Function));
    unsubscribe?.();
    expect(unsubscribed).toBe(true);
    expect(installDoublePaste({})).toBeUndefined();
  });
});
