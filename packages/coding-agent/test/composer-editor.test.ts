import { TUI, type Component, type EditorComponent, visibleWidth } from "@synthryn/sypi-tui";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { ComposerEditor } from "../src/modes/interactive/components/composer-editor.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { getEditorTheme, initTheme, theme } from "../src/modes/interactive/theme/theme.ts";

class TestEditor implements EditorComponent {
  text = "draft";
  disposed = false;
  onSubmit?: (text: string) => void;
  onChange?: (text: string) => void;

  getText(): string {
    return this.text;
  }

  setText(text: string): void {
    this.text = text;
    this.onChange?.(text);
  }

  handleInput(_data: string): void {}

  render(_width: number): string[] {
    return [];
  }

  invalidate(): void {}

  dispose(): void {
    this.disposed = true;
  }
}

type ReplacementContext = {
  editor: EditorComponent;
  defaultEditor: TestEditor & {
    borderColor: (text: string) => string;
    getPaddingX: () => number;
    getAutocompleteMaxVisible: () => number;
    actionHandlers: Map<string, () => void>;
  };
  editorComponentFactory: unknown;
  autocompleteProvider: undefined;
  keybindings: KeybindingsManager;
  ui: { setFocus: (component: Component) => void; requestRender: () => void };
  editorContainer: { clear: () => void; addChild: (component: Component) => void };
  showWarning: (message: string) => void;
  captureEditorDraft(editor: EditorComponent): unknown;
  restoreEditorDraft(editor: EditorComponent, snapshot: unknown): void;
  configureReplacementEditor(editor: EditorComponent, snapshot: unknown): void;
};

type InteractiveModePrivate = {
  setCustomEditorComponent(this: ReplacementContext, factory: unknown): void;
  captureEditorDraft(this: ReplacementContext, editor: EditorComponent): unknown;
  restoreEditorDraft(this: ReplacementContext, editor: EditorComponent, snapshot: unknown): void;
  configureReplacementEditor(
    this: ReplacementContext,
    editor: EditorComponent,
    snapshot: unknown,
  ): void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrivate;

type QueueActionContext = {
  compactionQueuedMessages: Array<{ text: string; mode: "steer" | "followUp" }>;
  editor: TestEditor;
  session: {
    removeLastQueuedMessage: () => { lane: "steer" | "followUp"; text: string } | undefined;
  };
  showStatus: (message: string) => void;
  updatePendingMessagesDisplay: () => void;
  takeLatestQueuedMessage(
    this: QueueActionContext,
  ): { mode: "steer" | "followUp"; text: string } | undefined;
};

type InteractiveQueuePrivate = {
  handleDequeue(this: QueueActionContext): void;
  handleDiscardQueued(this: QueueActionContext): void;
  takeLatestQueuedMessage(
    this: QueueActionContext,
  ): { mode: "steer" | "followUp"; text: string } | undefined;
};

const interactiveQueuePrototype = InteractiveMode.prototype as unknown as InteractiveQueuePrivate;

/** Border assertions need the glyphs, not the colour codes wrapped around them. */
function stripSgr(value: string): string {
  let result = "";
  let inEscape = false;
  for (const character of value) {
    if (inEscape) {
      if (character === "m") inEscape = false;
      continue;
    }
    if (character === "\x1b") {
      inEscape = true;
      continue;
    }
    result += character;
  }
  return result;
}

describe("package composer", () => {
  it("renders a semantic, width-safe composer at 20 columns", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(20, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.focused = true;
    const lines = composer.render(20);

    expect(lines.some((line) => line.includes("sypi"))).toBe(false);
    expect(lines.some((line) => line.includes("input active"))).toBe(false);
    expect(lines.some((line) => line.includes("enter send"))).toBe(true);
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("shows a useful prompt starter until the first character is typed", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(80, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.focused = true;

    expect(composer.render(80).join("\n")).toContain("Ask anything, edit files, run tools");
    composer.handleInput("x");
    expect(composer.render(80).join("\n")).not.toContain("Ask anything, edit files, run tools");
  });

  it("highlights command and skill invocations without styling their arguments", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(100, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.setText("/name example text here $review with notes !git status");

    const body = composer.render(100).find((line) => stripSgr(line).includes("/name")) ?? "";
    const accent = theme.getFgAnsi("accent");
    expect(body).toContain(`${accent}/name`);
    expect(body).toContain(`${accent}$review`);
    expect(body).toContain(`${accent}!git`);
    expect(body).not.toContain(`${accent}example`);
    expect(body).not.toContain(`${accent}with`);
    expect(body).not.toContain(`${accent}status`);
  });

  it("renders a live, inert custom placeholder without changing composer input", () => {
    initTheme("dark");
    const tui = new TUI(new VirtualTerminal(160, 24));
    const requestRender = vi.spyOn(tui, "requestRender");
    const composer = new ComposerEditor(tui, getEditorTheme(), KeybindingsManager.create(), {
      placeholder: "Start with the smallest useful change",
    });
    composer.focused = true;

    for (const width of [20, 80, 160]) {
      const lines = composer.render(width);
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    }
    expect(composer.render(80).join("\n")).toContain("Start with the smallest useful change");

    composer.setPlaceholder("\x1b[31m  Make it yours\nnow  \x1b[0m");
    expect(requestRender).toHaveBeenCalledOnce();
    expect(composer.getText()).toBe("");
    expect(composer.render(80).join("\n")).toContain("Make it yours now");
    expect(composer.render(80).join("\n")).not.toContain("[31m");

    composer.handleInput("x");
    expect(composer.render(80).join("\n")).not.toContain("Make it yours now");
  });

  it("keeps the idle hint concise and leaves launcher inventory to help", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(100, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );

    const bottom = stripSgr(composer.render(100).at(-1) ?? "");
    expect(bottom).toContain("enter send");
    expect(bottom).toContain("? help");
    expect(bottom).toContain("normal: ask");
    expect(bottom).toContain("shift+tab plan");
    expect(bottom).not.toContain("/ commands");
    expect(bottom).not.toContain(": settings");
    expect(bottom).not.toContain("> inherited");
    expect(bottom).not.toContain("$ skills");
    expect(bottom).not.toContain("@ context");
    expect(bottom).not.toContain("! shell");
    expect(bottom).not.toContain("= controls");
  });

  it("reserves ? and = only for an empty composer and keeps ctrl+r global", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(80, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    const help = vi.fn<() => void>();
    const controls = vi.fn<() => void>();
    const history = vi.fn<() => void>();
    composer.onAction("app.composer.help", help);
    composer.onAction("app.composer.controls", controls);
    composer.onAction("app.history.search", history);

    composer.handleInput("?");
    composer.handleInput("=");
    expect(help).toHaveBeenCalledOnce();
    expect(controls).toHaveBeenCalledOnce();
    expect(composer.getText()).toBe("");

    composer.handleInput("x");
    composer.handleInput("?");
    composer.handleInput("=");
    composer.handleInput("\u0012");
    expect(help).toHaveBeenCalledOnce();
    expect(controls).toHaveBeenCalledOnce();
    expect(history).toHaveBeenCalledOnce();
    expect(composer.getText()).toBe("x?=");
  });

  it("keeps the active goal on the right side of the composer frame", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(80, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.setGoal("ship the release");

    const top = stripSgr(composer.render(80)[0] ?? "");
    expect(top).toContain(" ship the release");
    expect(top.indexOf(" ship the release")).toBeGreaterThan(top.indexOf("prompt"));
    expect(top.endsWith("╮")).toBe(true);
    expect(visibleWidth(top)).toBe(80);
  });

  it("truncates a long goal without overflowing a narrow composer", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(20, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.setGoal("ship the release before the deadline");

    const top = stripSgr(composer.render(20)[0] ?? "");
    expect(top).toContain("");
    expect(top.endsWith("╮")).toBe(true);
    expect(visibleWidth(top)).toBe(20);
  });

  it("keeps the frame bounded when the terminal is below the normal minimum", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(5, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.setGoal("goal");

    expect(composer.render(5).every((line) => visibleWidth(line) <= 5)).toBe(true);
  });

  it("draws a fully bordered field, sides included, at every realistic width", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(160, 24)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.focused = true;

    for (const width of [20, 80, 160]) {
      const lines = composer.render(width);
      const bare = lines.map(stripSgr);
      const top = bare[0] ?? "";
      const bottom = bare[bare.length - 1] ?? "";
      expect(top.startsWith("╭"), `top corner at ${width}`).toBe(true);
      expect(top.endsWith("╮"), `top corner at ${width}`).toBe(true);
      expect(bottom.startsWith("╰"), `bottom corner at ${width}`).toBe(true);
      expect(bottom.endsWith("╯"), `bottom corner at ${width}`).toBe(true);
      expect(top, `top edge at ${width}`).not.toContain("input active");
      expect(top, `top edge brand at ${width}`).not.toContain("sypi");
      expect(bottom, `legend at ${width}`).toContain("enter send");
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    }

    // The rail columns are reserved before the text gets any width, so the
    // side walls survive at 20 columns exactly as they do at 80.
    expect(stripSgr(composer.render(20)[1] ?? "").startsWith("│")).toBe(true);
    expect(stripSgr(composer.render(80)[1] ?? "").startsWith("│")).toBe(true);
  });

  it("does not leave a gap after an empty top-edge corner", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(20, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    const edge = (
      composer as unknown as {
        edge(label: string, width: number, left: string, right: string): string;
      }
    ).edge("", 20, "╭", "╮");

    expect(stripSgr(edge)).toBe("╭──────────────────╮");
  });

  it("never draws a three-sided box: the frame is complete or deliberately absent", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(160, 24)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.focused = true;

    for (const width of [20, 24, 32, 38, 39, 40, 80]) {
      const lines = composer.render(width).map(stripSgr);
      const top = lines[0] ?? "";
      const bottom = lines[lines.length - 1] ?? "";
      const middle = lines.slice(1, -1);

      const hasCorners =
        top.startsWith("╭") && top.endsWith("╮") && bottom.startsWith("╰") && bottom.endsWith("╯");
      const hasSideWalls = middle.every((line) => line.startsWith("│") && line.endsWith("│"));

      // Every width in this sweep is well above the point where the frame's
      // own sides stop fitting, so it must always come back complete here —
      // this sweep is the regression guard for that. A width narrow enough
      // to drop the frame would still have to satisfy the same rule: corners
      // and side walls agree, never corners with no walls between them.
      expect(hasCorners, `top/bottom corners at ${width}`).toBe(true);
      expect(hasSideWalls, `side walls at ${width}`).toBe(true);
      expect(
        lines.every((line) => visibleWidth(line) <= width),
        `overflow at ${width}`,
      ).toBe(true);
    }
  });

  it("drops the frame outright rather than draw sides that don't fit", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(4, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.focused = true;

    // Below the frame's own minimum, the box is dropped entirely rather than
    // drawn with truncated sides.
    const lines = composer.render(4).map(stripSgr);
    expect(lines.some((line) => line.includes("╭") || line.includes("│"))).toBe(false);
    expect(lines.every((line) => visibleWidth(line) <= 4)).toBe(true);
  });

  it("shows explicit steer and follow-up actions while work owns the composer", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(80, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.focused = true;
    composer.setQueueActive(true);

    const lines = composer.render(80);
    const narrowLines = composer.render(20);
    expect(lines.some((line) => line.includes("enter steer"))).toBe(true);
    expect(lines.some((line) => line.includes("alt+enter follow-up"))).toBe(true);
    // The bottom edge truncates the legend rather than dropping it: the
    // narrow-viewport suites read the leading keys straight off the screen.
    expect(narrowLines.some((line) => line.includes("enter steer"))).toBe(true);
    expect(narrowLines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("shows the normal, plan, and auto Shift+Tab cycle", () => {
    initTheme("dark");
    const composer = new ComposerEditor(
      new TUI(new VirtualTerminal(80, 8)),
      getEditorTheme(),
      KeybindingsManager.create(),
    );
    composer.focused = true;

    const normalLines = composer.render(80);
    expect(normalLines.some((line) => line.includes("normal: ask"))).toBe(true);
    expect(normalLines.some((line) => line.includes("shift+tab plan"))).toBe(true);
    composer.setSessionMode("plan");
    const planLines = composer.render(80);
    expect(planLines.some((line) => line.includes("plan: read-only"))).toBe(true);
    expect(planLines.some((line) => line.includes("shift+tab auto"))).toBe(true);
    const narrowPlan = composer.render(20);
    expect(narrowPlan.some((line) => line.includes("plan: read-only"))).toBe(true);
    expect(narrowPlan.every((line) => visibleWidth(line) <= 20)).toBe(true);
    composer.setSessionMode("auto");
    const autoLines = composer.render(80);
    expect(autoLines.some((line) => line.includes("auto: no prompts"))).toBe(true);
    expect(autoLines.some((line) => line.includes("shift+tab normal"))).toBe(true);
  });

  it("restores only the newest queued item without replacing the current draft", () => {
    const statuses: string[] = [];
    const editor = new TestEditor();
    const context: QueueActionContext = {
      compactionQueuedMessages: [],
      editor,
      session: {
        removeLastQueuedMessage: () => ({ lane: "followUp", text: "queued" }),
      },
      showStatus: (message) => statuses.push(message),
      updatePendingMessagesDisplay: vi.fn<() => void>(),
      takeLatestQueuedMessage() {
        return interactiveQueuePrototype.takeLatestQueuedMessage.call(this);
      },
    };

    interactiveQueuePrototype.handleDequeue.call(context);

    expect(editor.getText()).toBe("queued\n\ndraft");
    expect(context.updatePendingMessagesDisplay).toHaveBeenCalledOnce();
    expect(statuses).toEqual(["queue: editing newest follow-up"]);
  });

  it("removes the newest compaction item without changing the draft", () => {
    const statuses: string[] = [];
    const editor = new TestEditor();
    const context: QueueActionContext = {
      compactionQueuedMessages: [
        { text: "first", mode: "steer" },
        { text: "remove me", mode: "followUp" },
      ],
      editor,
      session: { removeLastQueuedMessage: () => undefined },
      showStatus: (message) => statuses.push(message),
      updatePendingMessagesDisplay: vi.fn<() => void>(),
      takeLatestQueuedMessage() {
        return interactiveQueuePrototype.takeLatestQueuedMessage.call(this);
      },
    };

    interactiveQueuePrototype.handleDiscardQueued.call(context);

    expect(context.compactionQueuedMessages).toEqual([{ text: "first", mode: "steer" }]);
    expect(editor.getText()).toBe("draft");
    expect(context.updatePendingMessagesDisplay).toHaveBeenCalledOnce();
    expect(statuses).toEqual(["queue: removed newest follow-up"]);
  });

  it("keeps editor, draft, focus, and provider transaction intact when replacement fails", () => {
    const previous = new TestEditor();
    const defaultEditor = Object.assign(new TestEditor(), {
      borderColor: (text: string) => text,
      getPaddingX: () => 0,
      getAutocompleteMaxVisible: () => 5,
      actionHandlers: new Map<string, () => void>(),
    });
    const warnings: string[] = [];
    const focus: Component[] = [];
    const children: Component[] = [];
    const context: ReplacementContext = {
      editor: previous,
      defaultEditor,
      editorComponentFactory: undefined,
      autocompleteProvider: undefined,
      keybindings: KeybindingsManager.create(),
      ui: { setFocus: (component) => focus.push(component), requestRender: () => {} },
      editorContainer: {
        clear: () => children.splice(0),
        addChild: (component) => children.push(component),
      },
      showWarning: (message) => warnings.push(message),
      captureEditorDraft(editor) {
        return interactiveModePrototype.captureEditorDraft.call(this, editor);
      },
      restoreEditorDraft(editor, snapshot) {
        interactiveModePrototype.restoreEditorDraft.call(this, editor, snapshot);
      },
      configureReplacementEditor(editor, snapshot) {
        interactiveModePrototype.configureReplacementEditor.call(this, editor, snapshot);
      },
    };

    interactiveModePrototype.setCustomEditorComponent.call(context, () => {
      throw new Error("factory rejected");
    });

    expect(context.editor).toBe(previous);
    expect(previous.getText()).toBe("draft");
    expect(previous.disposed).toBe(false);
    expect(children).toEqual([]);
    expect(focus).toEqual([]);
    expect(warnings).toEqual(["factory rejected"]);
  });
});
