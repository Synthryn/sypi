import { setKeybindings } from "@synthryn/sypi-tui";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { persistFirstTimeSetup, shouldRunFirstTimeSetup } from "../src/cli/startup-ui.ts";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { createScopedSettingsReader } from "../src/core/profile.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import {
	FirstTimeSetupComponent,
	type FirstTimeSetupResult,
} from "../src/modes/interactive/components/first-time-setup.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

describe("shouldRunFirstTimeSetup", () => {
	const originalSypiExperimental = process.env.SYPI_EXPERIMENTAL;
	const originalAgentDir = process.env[ENV_AGENT_DIR];
	let tempDir: string;
	let settingsPath: string;
	let projectDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "sypi-first-time-setup-"));
		settingsPath = join(tempDir, "settings.json");
		projectDir = join(tempDir, "project");
		mkdirSync(projectDir, { recursive: true });
		process.env.SYPI_EXPERIMENTAL = "1";
		delete process.env[ENV_AGENT_DIR];
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
		if (originalSypiExperimental === undefined) {
			delete process.env.SYPI_EXPERIMENTAL;
		} else {
			process.env.SYPI_EXPERIMENTAL = originalSypiExperimental;
		}
		if (originalAgentDir === undefined) {
			delete process.env[ENV_AGENT_DIR];
		} else {
			process.env[ENV_AGENT_DIR] = originalAgentDir;
		}
	});

	function settingsManager(): SettingsManager {
		return SettingsManager.create(projectDir, tempDir);
	}

	it("returns true when experimental, default agent dir, and first-run settings are pending", () => {
		expect(shouldRunFirstTimeSetup(settingsManager())).toBe(true);
	});

	it("returns false when experimental features are disabled", () => {
		delete process.env.SYPI_EXPERIMENTAL;

		expect(shouldRunFirstTimeSetup(settingsManager())).toBe(false);
	});

	it("returns false when a custom agent dir is set", () => {
		process.env[ENV_AGENT_DIR] = tempDir;

		expect(shouldRunFirstTimeSetup(settingsManager())).toBe(false);
	});

	it("runs when settings exist but first-run settings remain pending", () => {
		writeFileSync(settingsPath, JSON.stringify({ defaultModel: "mock/model" }), "utf-8");

		expect(shouldRunFirstTimeSetup(settingsManager())).toBe(true);
	});

	it("returns false when first-run setup completed", () => {
		writeFileSync(settingsPath, JSON.stringify({ firstRun: { completedAt: 123 } }), "utf-8");

		expect(shouldRunFirstTimeSetup(settingsManager())).toBe(false);
	});

	it("defers malformed first-run state to repair", () => {
		writeFileSync(settingsPath, JSON.stringify({ firstRun: { completedAt: -1 } }), "utf-8");

		expect(shouldRunFirstTimeSetup(settingsManager())).toBe(false);
	});
});

describe("analytics settings", () => {
	it("defaults to disabled with no tracking identifier", () => {
		const manager = SettingsManager.inMemory();

		expect(manager.getEnableAnalytics()).toBe(false);
		expect(manager.getTrackingId()).toBeUndefined();
	});

	it("generates a tracking identifier on opt-in", () => {
		const manager = SettingsManager.inMemory();

		manager.setEnableAnalytics(true);

		expect(manager.getEnableAnalytics()).toBe(true);
		expect(manager.getTrackingId()).toMatch(/^[0-9a-f-]{36}$/);
	});

	it("does not generate a tracking identifier on opt-out", () => {
		const manager = SettingsManager.inMemory();

		manager.setEnableAnalytics(false);

		expect(manager.getEnableAnalytics()).toBe(false);
		expect(manager.getTrackingId()).toBeUndefined();
	});

	it("keeps the tracking identifier when toggling analytics", () => {
		const manager = SettingsManager.inMemory();

		manager.setEnableAnalytics(true);
		const trackingId = manager.getTrackingId();
		manager.setEnableAnalytics(false);
		manager.setEnableAnalytics(true);

		expect(manager.getTrackingId()).toBe(trackingId);
	});
});

describe("first-run completion settings", () => {
	let tempDir: string;
	let agentDir: string;
	let projectDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "sypi-first-run-completion-"));
		agentDir = join(tempDir, "agent");
		projectDir = join(tempDir, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(projectDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("persists accepted answers in one global settings transaction", async () => {
		const settingsPath = join(agentDir, "settings.json");
		writeFileSync(settingsPath, JSON.stringify({ defaultModel: "mock/model" }), "utf8");
		const manager = SettingsManager.create(projectDir, agentDir);

		persistFirstTimeSetup(manager, { theme: "dark", shareAnalytics: false }, () => 123);
		await manager.flush();

		expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
			defaultModel: "mock/model",
			theme: "dark",
			enableAnalytics: false,
			firstRun: { completedAt: 123 },
		});
		expect(manager.getFirstRunCompletion()).toEqual({ completedAt: 123 });
	});

	it("starts pending with scoped profile defaults and no settings artifact", () => {
		const profileDir = join(agentDir, "profiles");
		mkdirSync(profileDir, { recursive: true });
		writeFileSync(
			join(profileDir, "personal.json"),
			JSON.stringify({ settings: { theme: "light", enableAnalytics: true }, sibling: { secret: true } }),
			"utf8",
		);
		const manager = SettingsManager.create(projectDir, agentDir, {
			projectTrusted: false,
			scopedSettingsReader: createScopedSettingsReader({
				cwd: projectDir,
				agentDir,
				projectTrusted: false,
			}),
		});

		expect(manager.getFirstRunCompletion()).toBeUndefined();
		expect(manager.getFirstRunState()).toEqual({
			status: "pending",
			defaults: { theme: "light", shareAnalytics: false },
		});
		expect(existsSync(join(agentDir, "settings.json"))).toBe(false);
	});

	it("rejects an invalid completion timestamp without writing", () => {
		const manager = SettingsManager.create(projectDir, agentDir);

		expect(() => manager.completeFirstRun("dark", false, -1)).toThrow("timestamp");
		expect(existsSync(join(agentDir, "settings.json"))).toBe(false);
	});

	it("repairs an invalid persisted completion without dropping valid settings", async () => {
		const settingsPath = join(agentDir, "settings.json");
		writeFileSync(
			settingsPath,
			JSON.stringify({ defaultModel: "mock/model", firstRun: { completedAt: -1 } }),
			"utf8",
		);
		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getFirstRunCompletion()).toBeUndefined();
		expect(manager.getFirstRunState()).toMatchObject({ status: "repair" });
		expect(() => manager.completeFirstRun("dark", false, 123)).toThrow(
			"repair malformed first-run completion",
		);
		expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
			defaultModel: "mock/model",
			firstRun: { completedAt: -1 },
		});

		await manager.repairFirstRun({}, "dark", false, 123);
		expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
			defaultModel: "mock/model",
			theme: "dark",
			enableAnalytics: false,
			firstRun: { completedAt: 123 },
		});
	});

	it("requires explicit repair for fresh malformed settings", async () => {
		const settingsPath = join(agentDir, "settings.json");
		const malformed = '{ "defaultModel": "mock/model"';
		writeFileSync(settingsPath, malformed, "utf8");
		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getFirstRunState()).toMatchObject({ status: "repair" });
		expect(() => manager.completeFirstRun("dark", false, 123)).toThrow(
			"repair malformed global settings",
		);
		await manager.flush();
		expect(readFileSync(settingsPath, "utf8")).toBe(malformed);

		await manager.repairFirstRun({ defaultModel: "mock/model" }, "dark", false, 123);
		expect(manager.getFirstRunState()).toEqual({
			status: "complete",
			completion: { completedAt: 123 },
		});
		expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
			defaultModel: "mock/model",
			theme: "dark",
			enableAnalytics: false,
			firstRun: { completedAt: 123 },
		});
	});

	it("requires repair after a warm completion cache sees malformed settings", async () => {
		const settingsPath = join(agentDir, "settings.json");
		writeFileSync(settingsPath, JSON.stringify({ firstRun: { completedAt: 100 } }), "utf8");
		const manager = SettingsManager.create(projectDir, agentDir);
		expect(manager.getFirstRunState()).toEqual({
			status: "complete",
			completion: { completedAt: 100 },
		});

		const malformed = "{ malformed";
		writeFileSync(settingsPath, malformed, "utf8");
		await manager.reload();

		expect(manager.getFirstRunCompletion()).toBeUndefined();
		expect(manager.getFirstRunState()).toMatchObject({ status: "repair" });
		expect(() => manager.completeFirstRun("light", false, 200)).toThrow(
			"repair malformed global settings",
		);
		expect(readFileSync(settingsPath, "utf8")).toBe(malformed);
	});

	it("refuses repair when settings changed after malformed state was observed", async () => {
		const settingsPath = join(agentDir, "settings.json");
		writeFileSync(settingsPath, "{ malformed", "utf8");
		const manager = SettingsManager.create(projectDir, agentDir);
		writeFileSync(settingsPath, JSON.stringify({ theme: "external" }), "utf8");

		await expect(manager.repairFirstRun({}, "dark", false, 123)).rejects.toThrow(
			"settings changed; reload before repair",
		);
		expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({ theme: "external" });
	});
});

describe("first-time setup analytics default", () => {
	const CONFIRM = "\n";
	const DOWN = "j";

	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	function runSetup(keys: string[]): FirstTimeSetupResult | undefined {
		let submitted: FirstTimeSetupResult | undefined;
		const component = new FirstTimeSetupComponent({
			detectedTheme: "dark",
			onThemePreview: () => undefined,
			onSubmit: (result) => {
				submitted = result;
			},
			onCancel: () => undefined,
		});
		for (const key of keys) {
			component.handleInput(key);
		}
		return submitted;
	}

	it("does not enable analytics when the user confirms through every step", () => {
		const result = runSetup([CONFIRM, CONFIRM]);

		expect(result?.shareAnalytics).toBe(false);
	});

	it("enables analytics only after the user moves off the default option", () => {
		const result = runSetup([CONFIRM, DOWN, CONFIRM]);

		expect(result?.shareAnalytics).toBe(true);
	});
});
