import { describe, expect, it, vi } from "vitest";
import { RELEASE_NOTES_URL } from "../src/config.ts";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type ChangelogCommandContext = {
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
  onInputCallback?: (text: string) => void;
  pendingUserInputs: string[];
  showStatus: (message: string) => void;
};

type InteractiveModePrototype = {
  setupEditorSubmitHandler(this: ChangelogCommandContext): void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

describe("InteractiveMode /changelog", () => {
  it("advertises owned release notes without restoring local changelog readers", () => {
    expect(BUILTIN_SLASH_COMMANDS).toContainEqual({
      name: "changelog",
      description: "show release notes",
    });
    expect("handleChangelogCommand" in InteractiveMode.prototype).toBe(false);
    expect("getChangelogForDisplay" in InteractiveMode.prototype).toBe(false);
  });

  it("routes the command to the owned release-notes page", async () => {
    const showStatus = vi.fn<(message: string) => void>();
    const context: ChangelogCommandContext = {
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
        prompt: vi.fn<() => Promise<void>>(async () => {}),
      },
      flushPendingBashComponents: vi.fn<() => void>(),
      isExtensionCommand: () => false,
      pendingUserInputs: [],
      showStatus,
    };
    interactiveModePrototype.setupEditorSubmitHandler.call(context);

    await context.defaultEditor.onSubmit?.("/changelog");

    expect(context.pendingUserInputs).toEqual([]);
    expect(context.editor.setText).toHaveBeenCalledWith("");
    expect(showStatus).toHaveBeenCalledWith(`release notes: ${RELEASE_NOTES_URL}`);
  });
});
