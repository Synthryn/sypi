import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type ShareCommandContext = {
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
  confirmPromptCacheIdle: () => Promise<boolean>;
  isExtensionCommand: (text: string) => boolean;
  onInputCallback?: (input: { text: string; images: unknown[] }) => void;
  pendingUserInputs: Array<{ text: string; images: unknown[] }>;
};

type InteractiveModePrototype = {
  routeEditorSubmit(this: ShareCommandContext, text: string): Promise<void>;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

describe("InteractiveMode /share", () => {
  it("does not advertise session sharing", () => {
    expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("share");
  });

  it("does not intercept the removed command", async () => {
    const context: ShareCommandContext = {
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
      confirmPromptCacheIdle: vi.fn<() => Promise<boolean>>(async () => true),
      isExtensionCommand: () => false,
      pendingUserInputs: [],
    };
    await interactiveModePrototype.routeEditorSubmit.call(context, "/share");

    expect(context.pendingUserInputs).toEqual([{ text: "/share", images: [] }]);
    expect(context.editor.addToHistory).toHaveBeenCalledWith("/share");
  });
});
