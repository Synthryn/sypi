import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type ShareCommandContext = {
	showError: (message: string) => void;
};

type InteractiveModePrototype = {
	handleShareCommand(this: ShareCommandContext): Promise<void>;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

describe("InteractiveMode /share", () => {
	it("does not advertise session sharing", () => {
		expect(BUILTIN_SLASH_COMMANDS.map((command) => command.name)).not.toContain("share");
	});

	it("refuses session sharing without exporting or starting a process", async () => {
		const showError = vi.fn();

		await interactiveModePrototype.handleShareCommand.call({ showError });

		expect(showError).toHaveBeenCalledWith("session sharing unavailable - use /export");
	});
});
