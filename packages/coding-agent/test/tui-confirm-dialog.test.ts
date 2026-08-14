import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import {
  ConfirmDialog,
  type ConfirmDialogOptions,
  type ConfirmDialogResult,
  type ConfirmDialogSeverity,
} from "../src/core/tui/confirm-dialog.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";

function recordingTheme(): {
  readonly theme: Theme;
  readonly fg: ReturnType<typeof vi.fn<(role: string, text: string) => string>>;
  readonly bg: ReturnType<typeof vi.fn<(role: string, text: string) => string>>;
} {
  const fg = vi.fn<(role: string, text: string) => string>((_role, text) => text);
  const bg = vi.fn<(role: string, text: string) => string>((_role, text) => text);
  return {
    theme: {
      fg,
      bg,
      bold: (text: string): string => text,
      surface: (_role: string, text: string): string => text,
    } as unknown as Theme,
    fg,
    bg,
  };
}

function identityTheme(): Theme {
  return {
    fg: (_role: string, text: string): string => text,
    bg: (_role: string, text: string): string => text,
    bold: (text: string): string => text,
    surface: (_role: string, text: string): string => text,
  } as unknown as Theme;
}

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

function dialog<Value>(
  overrides: Partial<ConfirmDialogOptions<Value>> & {
    readonly confirmValue: Value;
    readonly onResult: (result: ConfirmDialogResult<Value>) => void;
  },
): ConfirmDialog<Value> {
  return new ConfirmDialog({
    title: "confirm change",
    message: "apply this change?",
    severity: "reversible",
    theme: identityTheme(),
    ...overrides,
  });
}

describe("core/tui ConfirmDialog", () => {
  it("uses safe severity defaults and honors an explicit default action", () => {
    const reversible = dialog({
      confirmValue: true,
      onResult: vi.fn<(result: ConfirmDialogResult<true>) => void>(),
    });
    const destructive = dialog({
      severity: "destructive",
      confirmValue: true,
      onResult: vi.fn<(result: ConfirmDialogResult<true>) => void>(),
    });
    const permission = dialog({
      severity: "permission",
      defaultAction: "confirm",
      confirmValue: true,
      onResult: vi.fn<(result: ConfirmDialogResult<true>) => void>(),
    });

    expect(reversible.getFocusedAction()).toBe("confirm");
    expect(destructive.getFocusedAction()).toBe("cancel");
    expect(permission.getFocusedAction()).toBe("confirm");
  });

  it("moves action focus with Tab, Shift+Tab, and arrow keys", () => {
    const component = dialog({
      confirmValue: true,
      onResult: vi.fn<(result: ConfirmDialogResult<true>) => void>(),
    });

    component.handleInput("\t");
    expect(component.getFocusedAction()).toBe("cancel");
    component.handleInput("\x1b[Z");
    expect(component.getFocusedAction()).toBe("confirm");
    component.inputLayer.handleInput({ type: "key", data: "\x1b[D" });
    expect(component.getFocusedAction()).toBe("cancel");
    component.inputLayer.handleInput({ type: "key", data: "\x1b[C" });
    expect(component.getFocusedAction()).toBe("confirm");
  });

  it("returns typed confirmation and settles only once", () => {
    const onResult = vi.fn<(result: ConfirmDialogResult<{ readonly id: number }>) => void>();
    const value = { id: 7 } as const;
    const component = dialog({ confirmValue: value, onResult });

    component.handleInput("\r");
    component.handleInput("q");

    expect(onResult).toHaveBeenCalledOnce();
    expect(onResult).toHaveBeenCalledWith({ action: "confirm", value });
    expect(component.cancelClaim.isActive()).toBe(false);
  });

  it("cancels through the focused action, q, Escape, and the cancel claim", () => {
    const callbacks = Array.from({ length: 4 }, () =>
      vi.fn<(result: ConfirmDialogResult<true>) => void>(),
    );
    const components = callbacks.map((onResult) =>
      dialog({ severity: "destructive", confirmValue: true, onResult }),
    );

    components[0]?.handleInput("\r");
    components[1]?.handleInput("q");
    components[2]?.handleInput("\x1b");
    components[3]?.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });

    for (const callback of callbacks) expect(callback).toHaveBeenCalledWith({ action: "cancel" });
  });

  it("styles every severity and exposes a non-color focus indicator", () => {
    const roles: Readonly<Record<ConfirmDialogSeverity, string>> = {
      reversible: "success",
      destructive: "error",
      permission: "warning",
    };

    for (const severity of Object.keys(roles) as ConfirmDialogSeverity[]) {
      const recording = recordingTheme();
      const component = dialog({
        severity,
        defaultAction: "confirm",
        theme: recording.theme,
        confirmLabel: "proceed",
        confirmValue: true,
        onResult: vi.fn<(result: ConfirmDialogResult<true>) => void>(),
      });
      const rendered = component.render(52).join("\n");
      expect(recording.fg).toHaveBeenCalledWith(
        roles[severity],
        expect.stringContaining(
          `[${severity === "reversible" ? "reversible change" : severity === "destructive" ? "destructive action" : "permission request"}]`,
        ),
      );
      expect(recording.bg).toHaveBeenCalledWith(
        "selectedBg",
        expect.stringContaining("> [proceed]"),
      );
      expect(rendered).toContain("> [proceed]");
    }
  });

  it("advertises pointer activation in its responsive legend", () => {
    const component = dialog({
      confirmValue: true,
      onResult: vi.fn<(result: ConfirmDialogResult<true>) => void>(),
    });

    expect(component.render(80).join("\n")).toContain("click/enter choose");
  });

  it("wraps long message and detail text while remaining safe at 20 columns", () => {
    const component = dialog({
      title: "a confirmation title that cannot fit",
      message: "this message is intentionally long enough to wrap across several terminal rows",
      details: [
        "first detail is also deliberately wider than the available content area",
        "second detail",
      ],
      confirmLabel: "apply the requested operation",
      cancelLabel: "leave everything unchanged",
      confirmValue: true,
      onResult: vi.fn<(result: ConfirmDialogResult<true>) => void>(),
    });

    const lines = component.renderViewport(20, 14);
    expect(lines.length).toBeLessThanOrEqual(14);
    expect(lines.some((line) => line.includes("this message"))).toBe(true);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
  });

  it("prioritizes both actions in a short viewport", () => {
    const component = dialog({
      message: "long content ".repeat(30),
      details: "more details ".repeat(30),
      confirmValue: true,
      onResult: vi.fn<(result: ConfirmDialogResult<true>) => void>(),
    });

    const lines = component.renderViewport(40, 6);
    expect(lines).toHaveLength(6);
    expect(lines.join("\n")).toContain("[cancel]");
    expect(lines.join("\n")).toContain("[confirm]");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(40);
  });

  it("supports hover, wheel, activation, dismissal, and copy-mode pointer safety", () => {
    const onResult = vi.fn<(result: ConfirmDialogResult<string>) => void>();
    const component = dialog({
      severity: "destructive",
      confirmValue: "deleted",
      onResult,
    });
    const regions: Array<RenderedRegion & { readonly column: number; readonly row: number }> = [];

    expect(component.pointerPolicy).toBe("full");
    component.renderViewport(44, 10, regionsInto(regions));
    const cancel = regions.find((region) => region.id === "confirm-dialog-action-cancel");
    const confirm = regions.find((region) => region.id === "confirm-dialog-action-confirm");
    expect(cancel).toEqual(
      expect.objectContaining({ column: 4, width: 38, height: 1, activateOnRelease: true }),
    );
    expect(confirm).toEqual(
      expect.objectContaining({ column: 4, width: 38, height: 1, activateOnRelease: true }),
    );

    confirm?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(component.getFocusedAction()).toBe("confirm");
    confirm?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(component.getFocusedAction()).toBe("cancel");
    confirm?.handlePointer({ kind: "activate", column: 0, row: 0, copyMode: true });
    expect(onResult).not.toHaveBeenCalled();
    confirm?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(onResult).toHaveBeenCalledWith({ action: "confirm", value: "deleted" });

    const dismissed = vi.fn<(result: ConfirmDialogResult<string>) => void>();
    const second = dialog({ confirmValue: "unused", onResult: dismissed });
    const secondRegions: RenderedRegion[] = [];
    second.render(40, regionsInto(secondRegions));
    secondRegions
      .find((region) => region.id === "confirm-dialog-action-cancel")
      ?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    expect(dismissed).toHaveBeenCalledWith({ action: "cancel" });
  });

  it("keeps disabled and invalid confirmations inert and visible", () => {
    const disabledResult = vi.fn<(result: ConfirmDialogResult<true>) => void>();
    const disabled = dialog({
      defaultAction: "confirm",
      confirmDisabled: true,
      confirmValue: true,
      onResult: disabledResult,
    });
    expect(disabled.getFocusedAction()).toBe("cancel");
    disabled.handleInput("\t");
    disabled.handleInput("\r");
    expect(disabled.render(44).join("\n")).toContain("(disabled)");
    expect(disabledResult).not.toHaveBeenCalled();

    const invalidResult = vi.fn<(result: ConfirmDialogResult<true>) => void>();
    const invalid = dialog({
      defaultAction: "confirm",
      validate: () => "type the resource name first",
      confirmValue: true,
      onResult: invalidResult,
    });
    invalid.handleInput("\t");
    invalid.handleInput("\r");
    expect(invalid.render(44).join("\n")).toContain("type the resource name first");
    expect(invalidResult).not.toHaveBeenCalled();
  });

  it("invalidates safely and disposes idempotently without late settlement", () => {
    const onResult = vi.fn<(result: ConfirmDialogResult<true>) => void>();
    const component = dialog({ confirmValue: true, onResult });

    component.invalidate();
    component.renderViewport(20, 6);
    component.dispose();
    component.dispose();
    component.handleInput("\r");
    component.cancelClaim.settle({ kind: "keyboard", data: "\x1b" });

    expect(component.cancelClaim.isActive()).toBe(false);
    expect(onResult).not.toHaveBeenCalled();
  });
});
