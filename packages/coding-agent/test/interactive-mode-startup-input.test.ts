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
  sessionManager: { getCwd: () => string };
  flushPendingBashComponents: () => void;
  confirmPromptCacheIdle: () => Promise<boolean>;
  onInputCallback?: (input: { text: string; images: unknown[] }) => void;
  pendingUserInputs: Array<{ text: string; images: unknown[] }>;
};

type InputContext = {
  onInputCallback?: (input: { text: string; images: unknown[] }) => void;
  pendingUserInputs: Array<{ text: string; images: unknown[] }>;
};

type InteractiveModePrivate = {
  setupEditorSubmitHandler(this: {
    defaultEditor: { onSubmit?: (text: string) => void };
    routeEditorSubmit(text: string): Promise<void>;
    showError(message: string): void;
  }): void;
  routeEditorSubmit(this: SubmitContext, text: string): Promise<void>;
  getUserInput(this: InputContext): Promise<{ text: string; images: unknown[] }>;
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
      prompt: vi.fn<(text: string, options?: unknown) => Promise<void>>(async () => {}),
    },
    sessionManager: { getCwd: () => "/" },
    flushPendingBashComponents: vi.fn<() => void>(),
    confirmPromptCacheIdle: vi.fn<() => Promise<boolean>>(async () => true),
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

    await interactiveModePrototype.routeEditorSubmit.call(context, " early prompt ");

    expect(context.pendingUserInputs).toEqual([{ text: "early prompt", images: [] }]);
    expect(context.flushPendingBashComponents).toHaveBeenCalledTimes(1);
    expect(context.editor.addToHistory).toHaveBeenCalledWith("early prompt");
  });

  it("keeps editor submission void and reports async route failures", async () => {
    const failure = new Error("route failed");
    const defaultEditor: { onSubmit?: (text: string) => void } = {};
    const showError = vi.fn<(message: string) => void>();
    const routeEditorSubmit = vi.fn<(text: string) => Promise<void>>(async () => {
      throw failure;
    });
    interactiveModePrototype.setupEditorSubmitHandler.call({
      defaultEditor,
      routeEditorSubmit,
      showError,
    });

    expect(defaultEditor.onSubmit?.("prompt")).toBeUndefined();
    await vi.waitFor(() => expect(showError).toHaveBeenCalledWith(failure.message));
  });

  it("returns queued startup input before installing a new input callback", async () => {
    const context: InputContext = {
      pendingUserInputs: [{ text: "queued prompt", images: [] }],
    };

    await expect(interactiveModePrototype.getUserInput.call(context)).resolves.toEqual({
      text: "queued prompt",
      images: [],
    });
    expect(context.onInputCallback).toBeUndefined();
    expect(context.pendingUserInputs).toEqual([]);
  });
});
