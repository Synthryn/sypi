import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type ChangelogCommandContext = {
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
  onInputCallback?: (text: string) => void;
  pendingUserInputs: Array<{ text: string; images: unknown[] }>;
  showStatus: (message: string) => void;
};

type InteractiveModePrototype = {
  routeEditorSubmit(this: ChangelogCommandContext, text: string): Promise<void>;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

describe("InteractiveMode /changelog", () => {
  it("does not advertise or intercept the retired command", async () => {
    const commandNames = BUILTIN_SLASH_COMMANDS.map((command) => command.name);
    expect(commandNames).not.toContain("changelog");
    expect(commandNames).toEqual(expect.arrayContaining(["exit", "review", "effort"]));
    expect("handleChangelogCommand" in InteractiveMode.prototype).toBe(false);
    expect("getChangelogForDisplay" in InteractiveMode.prototype).toBe(false);
    const showStatus = vi.fn<(message: string) => void>();
    const context: ChangelogCommandContext = {
      options: {},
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
      confirmPromptCacheIdle: vi.fn<() => Promise<boolean>>(async () => true),
      isExtensionCommand: () => false,
      pendingUserInputs: [],
      showStatus,
    };
    await interactiveModePrototype.routeEditorSubmit.call(context, "/changelog");

    expect(context.pendingUserInputs).toEqual([{ text: "/changelog", images: [] }]);
    expect(context.editor.setText).not.toHaveBeenCalled();
    expect(showStatus).not.toHaveBeenCalled();
  });
});
