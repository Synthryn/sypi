import { describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type SubmitContext = {
  defaultEditor: { onSubmit?: (text: string) => void };
  editor: {
    addToHistory?: (text: string) => void;
    setText: (text: string) => void;
  };
  session: {
    isCompacting: boolean;
    isStreaming: boolean;
    isBashRunning: boolean;
    prompt: (text: string, options?: unknown) => Promise<void>;
  };
  flushPendingBashComponents: () => void;
  onInputCallback?: (text: string) => void;
  pendingUserInputs: string[];
};

type InputContext = {
  onInputCallback?: (text: string) => void;
  pendingUserInputs: string[];
};

type InteractiveModePrivate = {
  setupEditorSubmitHandler(this: SubmitContext): void;
  getUserInput(this: InputContext): Promise<string>;
  showSearchFallbackWarnings(
    this: { setStartupDiagnostic(diagnostic: unknown): void },
    fdPath: string | undefined,
    rgPath: string | undefined,
  ): void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrivate;

function createSubmitContext(): SubmitContext {
  return {
    defaultEditor: {},
    editor: {
      addToHistory: vi.fn<(text: string) => void>(),
      setText: vi.fn<(text: string) => void>(),
    },
    session: {
      isCompacting: false,
      isStreaming: false,
      isBashRunning: false,
      prompt: vi.fn<() => Promise<void>>(async () => {}),
    },
    flushPendingBashComponents: vi.fn<() => void>(),
    pendingUserInputs: [],
  };
}

describe("InteractiveMode startup input", () => {
  it("records first-run fallback diagnostics for unavailable search tools", () => {
    const setStartupDiagnostic = vi.fn<(diagnostic: unknown) => void>();

    interactiveModePrototype.showSearchFallbackWarnings.call(
      { setStartupDiagnostic },
      undefined,
      undefined,
    );

    expect(setStartupDiagnostic).toHaveBeenCalledTimes(2);
    expect(setStartupDiagnostic).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        id: "startup:fd",
        severity: "warning",
        summary: "file search fallback is active",
        detail: "fd is unavailable; autocomplete uses its built-in fallback",
        action: { id: "command:/doctor", label: "run doctor" },
      }),
    );
    expect(setStartupDiagnostic).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        id: "startup:rg",
        severity: "warning",
        summary: "search fallback is active",
        detail: "ripgrep is unavailable; search uses its built-in fallback",
        action: { id: "command:/doctor", label: "run doctor" },
      }),
    );
  });

  it("does not record search fallback diagnostics when both tools are available", () => {
    const setStartupDiagnostic = vi.fn<(diagnostic: unknown) => void>();

    interactiveModePrototype.showSearchFallbackWarnings.call({ setStartupDiagnostic }, "fd", "rg");

    expect(setStartupDiagnostic).not.toHaveBeenCalled();
  });

  it("queues a normal prompt submitted before the input callback is installed", async () => {
    const context = createSubmitContext();
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.(" early prompt ");

    expect(context.pendingUserInputs).toEqual(["early prompt"]);
    expect(context.flushPendingBashComponents).toHaveBeenCalledTimes(1);
    expect(context.editor.addToHistory).toHaveBeenCalledWith("early prompt");
  });

  it("returns queued startup input before installing a new input callback", async () => {
    const context: InputContext = {
      pendingUserInputs: ["queued prompt"],
    };

    await expect(interactiveModePrototype.getUserInput.call(context)).resolves.toBe(
      "queued prompt",
    );
    expect(context.onInputCallback).toBeUndefined();
    expect(context.pendingUserInputs).toEqual([]);
  });
});
