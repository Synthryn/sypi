import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type StartupFixture = {
	init: () => Promise<void>;
	session: {
		modelRuntime: {
			refresh: () => Promise<void>;
			getError: () => undefined;
		};
		prompt: (text: string, options?: unknown) => Promise<void>;
	};
	options: {
		migratedProviders?: string[];
		modelFallbackMessage?: string;
		initialMessage?: string;
		initialImages?: unknown;
		initialMessages?: string[];
	};
	checkTmuxKeyboardSetup: () => Promise<undefined>;
	showWarning: (message: string) => void;
	showError: (message: string) => void;
	maybeWarnAboutAnthropicSubscriptionAuth: () => Promise<void>;
	getUserInput: () => Promise<string>;
};

const runInteractiveMode = InteractiveMode.prototype.run as unknown as (this: StartupFixture) => Promise<void>;
const interactiveModeSource = readFileSync(
	fileURLToPath(new URL("../src/modes/interactive/interactive-mode.ts", import.meta.url)),
	"utf8",
);

describe("startup update check", () => {
	it("has no third-party target while update checking is disabled", () => {
		expect(existsSync(fileURLToPath(new URL("../src/utils/version-check.ts", import.meta.url)))).toBe(false);
		expect(interactiveModeSource).not.toContain("https://pi.dev/api/latest-version");
		expect(interactiveModeSource).not.toContain("checkForNewPiVersion");
	});

	it("makes no request or output during startup", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const fixture: StartupFixture = {
			init: vi.fn(async () => {}),
			session: {
				modelRuntime: {
					refresh: vi.fn(async () => {}),
					getError: vi.fn(() => undefined),
				},
				prompt: vi.fn(async () => {}),
			},
			options: {},
			checkTmuxKeyboardSetup: vi.fn(async () => undefined),
			showWarning: vi.fn(),
			showError: vi.fn(),
			maybeWarnAboutAnthropicSubscriptionAuth: vi.fn(async () => {}),
			getUserInput: vi.fn(async () => {
				throw new Error("stop startup");
			}),
		};

		try {
			await expect(runInteractiveMode.call(fixture)).rejects.toThrow("stop startup");
			expect(fetchMock).not.toHaveBeenCalled();
			expect(logSpy).not.toHaveBeenCalled();
		} finally {
			logSpy.mockRestore();
			vi.unstubAllGlobals();
		}
	});
});
