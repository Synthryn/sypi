import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import { TextInput, TextPrompt, type TextPromptOptions } from "../src/core/tui/text-prompt.ts";
import type { BoundTheme } from "../src/core/tui/span.ts";

const theme: BoundTheme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};

function regionsInto(
  regions: Array<RenderedRegion & { readonly column: number; readonly row: number }>,
  rowOffset = 0,
  columnOffset = 0,
): RenderContext {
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

function prompt(overrides: Partial<TextPromptOptions> = {}): TextPrompt {
  return new TextPrompt({
    theme,
    onSubmit: vi.fn<(value: string) => void>(),
    onCancel: vi.fn<() => void>(),
    ...overrides,
  });
}

describe("core/tui TextPrompt", () => {
  it("prefills at the end, edits, and submits exactly once", () => {
    const onSubmit = vi.fn<(value: string) => void>();
    const component = new TextInput({
      theme,
      initialValue: "Ada",
      onSubmit,
      onCancel: vi.fn<() => void>(),
    });

    expect(component.focused).toBe(true);
    expect(component.getValue()).toBe("Ada");
    component.handleInput("!");
    component.handleInput("\r");
    component.handleInput("\r");

    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit).toHaveBeenCalledWith("Ada!");
    expect(component.cancelClaim.isActive()).toBe(false);
  });

  it("renders placeholder, status, and validation feedback in priority order", () => {
    const requestRender = vi.fn<() => void>();
    const component = prompt({
      placeholder: "type a name",
      validate: (value) => (value.trim() === "" ? "name is required" : undefined),
      requestRender,
    });

    expect(component.render(30).join("\n")).toContain("type a name");
    component.setStatus({ message: "ready for input", tone: "success" });
    expect(component.render(30).join("\n")).toContain("ready for input");
    expect(component.render(30).join("\n")).not.toContain("type a name");

    component.handleInput("\r");
    expect(component.render(30).join("\n")).toContain("name is required");
    component.handleInput("a");
    expect(component.render(30).join("\n")).not.toContain("name is required");
    expect(component.render(30).join("\n")).toContain("ready for input");
    expect(requestRender).toHaveBeenCalled();
  });

  it("keeps input, submit, cancel, hover, and copy-mode pointer behavior aligned", () => {
    const onSubmit = vi.fn<(value: string) => void>();
    const onCancel = vi.fn<() => void>();
    const component = prompt({ initialValue: "ship", onSubmit, onCancel });
    const regions: Array<RenderedRegion & { readonly column: number; readonly row: number }> = [];

    component.render(20, regionsInto(regions, 2, 3));
    expect(regions.map((region) => region.id)).toEqual([
      "text-prompt-input",
      "text-prompt-submit",
      "text-prompt-cancel",
    ]);
    expect(regions.every((region) => region.activateOnRelease)).toBe(true);
    expect(regions[0]).toEqual(expect.objectContaining({ row: 2, column: 3, width: 20 }));

    const cancel = regions.find((region) => region.id === "text-prompt-cancel");
    const submit = regions.find((region) => region.id === "text-prompt-submit");
    cancel?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(component.getFocusTarget()).toBe("cancel");
    submit?.handlePointer({ kind: "activate", column: 0, row: 0, copyMode: true });
    expect(onSubmit).not.toHaveBeenCalled();
    submit?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onSubmit).toHaveBeenCalledWith("ship");
    expect(onCancel).not.toHaveBeenCalled();

    const cancelled = vi.fn<() => void>();
    const second = prompt({ onCancel: cancelled });
    const secondRegions: RenderedRegion[] = [];
    second.render(20, regionsInto(secondRegions));
    secondRegions
      .find((region) => region.id === "text-prompt-cancel")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("routes typed input through its input layer and owns semantic cancellation", () => {
    const onCancel = vi.fn<() => void>();
    const component = prompt({ onCancel });

    component.inputLayer.handleInput({ type: "key", data: "q" });
    expect(component.getValue()).toBe("q");
    component.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    expect(onCancel).toHaveBeenCalledOnce();

    const disposedCancel = vi.fn<() => void>();
    const disposed = prompt({ onCancel: disposedCancel });
    disposed.invalidate();
    disposed.dispose();
    disposed.dispose();
    disposed.handleInput("\x1b");
    disposed.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });
    expect(disposed.cancelClaim.isActive()).toBe(false);
    expect(disposedCancel).not.toHaveBeenCalled();
  });

  it("notifies only actual live value changes and stops after disposal", () => {
    const onChange = vi.fn<(value: string) => void>();
    const component = prompt({ initialValue: "seed", onChange });

    expect(onChange).not.toHaveBeenCalled();
    component.setValue("seed");
    component.handleInput("\x1b[D");
    expect(onChange).not.toHaveBeenCalled();

    component.handleInput("!");
    expect(onChange).toHaveBeenLastCalledWith("see!d");
    component.setValue("next\nvalue");
    expect(onChange).toHaveBeenLastCalledWith("next value");
    component.setValue("next value");
    expect(onChange).toHaveBeenCalledTimes(2);

    const regions: RenderedRegion[] = [];
    component.handleInput("\t");
    component.render(20, regionsInto(regions));
    regions
      .find((region) => region.id === "text-prompt-input")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    component.inputLayer.handleInput({ type: "key", data: "?" });
    expect(component.getFocusTarget()).toBe("input");
    expect(onChange).toHaveBeenLastCalledWith("next value?");

    const callsBeforeDispose = onChange.mock.calls.length;
    component.dispose();
    component.setValue("late");
    component.handleInput("x");
    expect(onChange).toHaveBeenCalledTimes(callsBeforeDispose);
  });

  it("stays width-safe, row-bounded, and single-line with hostile values", () => {
    const component = prompt({
      initialValue: "first\r\nsecond\tvalue",
      placeholder: "a placeholder that needs several rows to render safely",
      submitLabel: "submit this long value",
      cancelLabel: "leave it unchanged",
    });

    expect(component.getValue()).toBe("first second    value");
    component.setValue("");
    for (const width of [1, 20, 80]) {
      const lines = component.render(width);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      const viewport = component.renderViewport(width, 3);
      expect(viewport.length).toBeLessThanOrEqual(3);
      for (const line of viewport) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });
});
