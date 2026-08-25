import {
  Container,
  type Component,
  type EditorComponent,
  type RenderContext,
  type RenderedRegion,
  setKeybindings,
  TUI,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { InteractiveExtensionDialogs } from "../src/modes/interactive/interactive-extension-dialogs.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

class TestEditor implements EditorComponent {
  onSubmit?: (text: string) => void;
  onChange?: (text: string) => void;
  private text = "";

  getText(): string {
    return this.text;
  }

  setText(text: string): void {
    this.text = text;
    this.onChange?.(text);
  }

  handleInput(_data: string): void {}

  render(_width: number): string[] {
    return ["editor"];
  }

  invalidate(): void {}
}

interface DialogFixture {
  readonly dialogs: InteractiveExtensionDialogs;
  readonly editor: TestEditor;
  readonly editorContainer: Container;
  readonly ui: TUI;
}

function fixture(): DialogFixture {
  const ui = new TUI(new VirtualTerminal(80, 24));
  const editor = new TestEditor();
  const editorContainer = new Container();
  editorContainer.addChild(editor);
  ui.addChild(editorContainer);
  ui.setFocus(editor);
  const dialogs = new InteractiveExtensionDialogs({
    ui,
    keybindings: new KeybindingsManager(),
    editorContainer,
    getEditor: () => editor,
    getExternalEditorCommand: () => undefined,
    toggleToolOutputExpansion: () => {},
  });
  return { dialogs, editor, editorContainer, ui };
}

function activeDialog({ editorContainer }: DialogFixture): Component {
  const component = editorContainer.children[0];
  if (component === undefined) throw new Error("expected an active extension dialog");
  return component;
}

function regionsInto(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: rowOffset + region.row,
        column: columnOffset + region.column,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      regionsInto(regions, rowOffset + rows, columnOffset + columns),
  };
}

function expectEditorRestored({ editor, editorContainer, ui }: DialogFixture): void {
  expect(editorContainer.children).toEqual([editor]);
  expect(ui.getFocus()).toBe(editor);
}

describe("InteractiveExtensionDialogs", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("mounts the shared confirmation and preserves the Yes-first boolean contract", async () => {
    const current = fixture();
    const result = current.dialogs.showConfirm("apply change", "save this value?");
    const component = activeDialog(current);
    const rendered = stripAnsi(component.render(60).join("\n"));

    expect(current.ui.getFocus()).toBe(component);
    expect(rendered).toContain("apply change");
    expect(rendered).toContain("save this value?");
    expect(rendered).toContain("[reversible change]");
    expect(rendered).toContain("> [Yes]");
    expect(rendered).toContain("[No]");

    component.handleInput?.("\n");

    await expect(result).resolves.toBe(true);
    expectEditorRestored(current);
  });

  it("offers pointer cancellation and safe narrow viewport rendering", async () => {
    const current = fixture();
    const result = current.dialogs.showConfirm("keep changes", "continue?");
    const component = activeDialog(current);
    const regions: RenderedRegion[] = [];
    const lines = component.renderViewport?.(20, 8, regionsInto(regions)) ?? component.render(20);

    expect(lines.length).toBeLessThanOrEqual(8);
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    regions
      .find((region) => region.id === "confirm-dialog-action-cancel")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });

    await expect(result).resolves.toBe(false);
    expectEditorRestored(current);
  });

  it("returns false for pre-aborted and live-aborted confirmations", async () => {
    const preAborted = fixture();
    const preAbortController = new AbortController();
    preAbortController.abort();

    await expect(
      preAborted.dialogs.showConfirm("apply", "continue?", {
        signal: preAbortController.signal,
      }),
    ).resolves.toBe(false);
    expectEditorRestored(preAborted);

    const liveAborted = fixture();
    const liveAbortController = new AbortController();
    const result = liveAborted.dialogs.showConfirm("apply", "continue?", {
      signal: liveAbortController.signal,
    });
    liveAbortController.abort();

    await expect(result).resolves.toBe(false);
    expectEditorRestored(liveAborted);
  });

  it("preserves countdown display and timeout dismissal", async () => {
    vi.useFakeTimers();
    const current = fixture();
    const result = current.dialogs.showConfirm("apply", "continue?", { timeout: 1_500 });

    expect(stripAnsi(activeDialog(current).render(60).join("\n"))).toContain("apply (2s)");
    await vi.advanceTimersByTimeAsync(1_500);

    await expect(result).resolves.toBe(false);
    expectEditorRestored(current);
  });

  it("keeps shared form input mounting, submission, and restoration intact", async () => {
    const current = fixture();
    const result = current.dialogs.showInput("extension value", "type a value");
    const component = activeDialog(current);

    expect(stripAnsi(component.render(60).join("\n"))).toContain("type a value");
    component.handleInput?.("chosen");
    component.handleInput?.("\n");

    await expect(result).resolves.toBe("chosen");
    expectEditorRestored(current);
  });

  it("makes editor submit and cancel hints release-clickable", async () => {
    const submitFixture = fixture();
    const submitResult = submitFixture.dialogs.showEditor("extension editor", "prefilled");
    const submitRegions: RenderedRegion[] = [];
    const submitLines = activeDialog(submitFixture).render(20, regionsInto(submitRegions));

    expect(submitLines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(stripAnsi(submitLines.join("\n"))).toContain("click submit");
    const submit = submitRegions.find((region) => region.id === "extension-editor-submit");
    expect(submit).toBeDefined();
    submit?.handlePointer({ kind: "activate", column: 0, row: 0 });

    await expect(submitResult).resolves.toBe("prefilled");
    expectEditorRestored(submitFixture);

    const cancelFixture = fixture();
    const cancelResult = cancelFixture.dialogs.showEditor("extension editor", "prefilled");
    const cancelRegions: RenderedRegion[] = [];
    activeDialog(cancelFixture).render(20, regionsInto(cancelRegions));
    const cancel = cancelRegions.find((region) => region.id === "extension-editor-cancel");
    expect(cancel).toBeDefined();
    cancel?.handlePointer({ kind: "activate", column: 0, row: 0 });

    await expect(cancelResult).resolves.toBeUndefined();
    expectEditorRestored(cancelFixture);
  });
});
