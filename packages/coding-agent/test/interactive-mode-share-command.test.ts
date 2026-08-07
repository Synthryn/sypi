import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type ShareCommandContext = {
  defaultEditor: { onSubmit?: (text: string) => void | Promise<void> };
  options: {};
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
  isExtensionCommand: (text: string) => boolean;
  onInputCallback?: (input: { text: string; images: unknown[] }) => void;
  pendingUserInputs: Array<{ text: string; images: unknown[] }>;
};

type InteractiveModePrototype = {
  setupEditorSubmitHandler(this: ShareCommandContext): void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

describe("InteractiveMode /share", () => {
  it("does not advertise session sharing", () => {
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("share");
  });

  it("does not intercept the removed command", async () => {
    const context: ShareCommandContext = {
      defaultEditor: {},
      options: {},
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
      flushPendingBashComponents: vi.fn<() => void>(),
      isExtensionCommand: () => false,
      pendingUserInputs: [],
    };
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/share");

    expect(context.pendingUserInputs).toEqual([{ text: "/share", images: [] }]);
    expect(context.editor.addToHistory).toHaveBeenCalledWith("/share");
  });
});
