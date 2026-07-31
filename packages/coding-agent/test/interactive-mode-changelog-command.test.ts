import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type ChangelogCommandContext = {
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

type InteractiveModePrototype = {
	setupEditorSubmitHandler(this: ChangelogCommandContext): void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

describe("InteractiveMode /changelog", () => {
	it("does not advertise the inherited changelog", () => {
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("changelog");
		expect("handleChangelogCommand" in InteractiveMode.prototype).toBe(false);
		expect("getChangelogForDisplay" in InteractiveMode.prototype).toBe(false);
	});

	it("does not intercept the removed command", async () => {
		const context: ChangelogCommandContext = {
			defaultEditor: {},
			editor: { addToHistory: vi.fn(), setText: vi.fn() },
			session: {
				isCompacting: false,
				isStreaming: false,
				isBashRunning: false,
				prompt: vi.fn(async () => {}),
			},
			flushPendingBashComponents: vi.fn(),
			pendingUserInputs: [],
		};
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.("/changelog");

		expect(context.pendingUserInputs).toEqual(["/changelog"]);
		expect(context.editor.addToHistory).toHaveBeenCalledWith("/changelog");
	});
});
