import {
  type RenderContext,
  type RenderedRegion,
  setKeybindings,
  type TUI,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { ExtensionInputComponent } from "../src/modes/interactive/components/extension-input.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function contextInto(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      contextInto(regions, rowOffset + rows, columnOffset + columns),
  };
}

function tui(requestRender = vi.fn<() => void>()): TUI {
  return { requestRender } as unknown as TUI;
}

describe("ExtensionInputComponent", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  it("submits through the shared form while preserving title, placeholder, and focus", async () => {
    const submitted = vi.fn<(value: string) => void>();
    const cancelled = vi.fn<() => void>();
    const component = new ExtensionInputComponent(
      "extension value",
      "type a value",
      submitted,
      cancelled,
      { tui: tui() },
    );

    component.focused = true;
    const output = stripAnsi(component.render(60).join("\n"));
    expect(component.focused).toBe(true);
    expect(output).toContain("extension value");
    expect(output).toContain("type a value");

    component.handleInput("chosen");
    component.handleInput("\n");

    await vi.waitFor(() => expect(submitted).toHaveBeenCalledWith("chosen"));
    expect(cancelled).not.toHaveBeenCalled();
    component.dispose();
    component.dispose();
  });

  it("offers pointer submission, safe cancellation, and narrow viewport bounds", async () => {
    const submitted = vi.fn<(value: string) => void>();
    const cancelled = vi.fn<() => void>();
    const component = new ExtensionInputComponent("value", undefined, submitted, cancelled);
    const regions: RenderedRegion[] = [];
    const lines = component.renderViewport(20, 8, contextInto(regions));

    expect(lines.length).toBeLessThanOrEqual(8);
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    regions
      .find((region) => region.id === "form-submit")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await vi.waitFor(() => expect(submitted).toHaveBeenCalledWith(""));

    const cancellable = new ExtensionInputComponent("value", undefined, submitted, cancelled);
    cancellable.cancelClaim?.settle({ kind: "keyboard", data: "\x1b" });
    cancellable.cancelClaim?.settle({ kind: "keyboard", data: "\x1b" });
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("prefills the shared modal input when editing existing text", () => {
    const component = new ExtensionInputComponent(
      "edit value",
      "type a value",
      () => {},
      () => {},
      { initialValue: "existing" },
    );

    expect(stripAnsi(component.render(60).join("\n"))).toContain("existing");
    component.dispose();
  });
});
