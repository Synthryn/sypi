import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type CommandContext = {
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
	handleModelCommand: (searchTerm?: string) => Promise<void>;
	showSettingsSelector: () => void;
	shutdown: () => Promise<void>;
	onInputCallback?: (text: string) => void;
	pendingUserInputs: string[];
};

type InteractiveModePrototype = {
	setupEditorSubmitHandler(this: CommandContext): void;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

function createContext(): CommandContext {
	return {
		defaultEditor: {},
		editor: { addToHistory: vi.fn(), setText: vi.fn() },
		session: {
			isCompacting: false,
			isStreaming: false,
			isBashRunning: false,
			prompt: vi.fn(async () => {}),
		},
		flushPendingBashComponents: vi.fn(),
		handleModelCommand: vi.fn(async () => {}),
		showSettingsSelector: vi.fn(),
		shutdown: vi.fn(async () => {}),
		pendingUserInputs: [],
	};
}

describe("InteractiveMode canonical command aliases", () => {
	it("routes /exit and hidden /quit through one shutdown handler", async () => {
		const context = createContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.("/exit");
		await context.defaultEditor.onSubmit?.("/quit");

		expect(context.shutdown).toHaveBeenCalledTimes(2);
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).toContain("exit");
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("quit");
	});

	it("routes /models arguments to /model without another palette row", async () => {
		const context = createContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.("/models anthropic/sonnet");

		expect(context.handleModelCommand).toHaveBeenCalledWith("anthropic/sonnet");
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("models");
	});

	it("routes retired customization commands to Settings", async () => {
		const context = createContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.("/config");
		await context.defaultEditor.onSubmit?.("/profile");
		await context.defaultEditor.onSubmit?.("/theme");
		await context.defaultEditor.onSubmit?.("/presentation");

		expect(context.showSettingsSelector).toHaveBeenCalledTimes(4);
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("config");
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("profile");
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("theme");
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("presentation");
	});

	it("does not intercept removed /copy and /hotkeys commands", async () => {
		const context = createContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.("/copy");
		await context.defaultEditor.onSubmit?.("/hotkeys");

		expect(context.pendingUserInputs).toEqual(["/copy", "/hotkeys"]);
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("copy");
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("hotkeys");
	});
});
