import { mkdtempSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { ProfileWorkspaceComponent } from "../src/modes/interactive/components/profile-workspace.ts";
import { writeProfileDocument } from "../src/core/profile.ts";

let agentDir: string;

beforeEach(() => {
	agentDir = mkdtempSync(join(tmpdir(), "sypi-profiles-"));
	mkdirSync(join(agentDir, "profiles"));
	writeProfileDocument(agentDir, "personal", { model: "provider/personal" });
	initTheme("dark", true);
});

afterEach(() => rmSync(agentDir, { recursive: true, force: true }));

function workspace(onUse = vi.fn<(name: string) => void>()): ProfileWorkspaceComponent {
	return new ProfileWorkspaceComponent({
		agentDir,
		activeProfile: () => "personal",
		onUse,
		onNotice: () => {},
		onClose: () => {},
		now: () => new Date("2026-08-01T00:00:00.000Z"),
	});
}

describe("ProfileWorkspaceComponent", () => {
	it.each([20, 80, 160])("keeps the profile route usable at %i columns", (width) => {
		const component = workspace();
		expect(component.render(width).join("\n")).toContain("profiles");
		component.handleInput("\u001b[B");
		component.handleInput("\r");
		for (const character of "work") component.handleInput(character);
		component.handleInput("\r");
		expect(component.render(width).join("\n")).toContain("profile · work");
	});

	it("creates, duplicates, and retires profiles through one focused route", () => {
		const component = workspace();
		component.handleInput("\u001b[B");
		component.handleInput("\r");
		for (const character of "work") component.handleInput(character);
		component.handleInput("\r");
		component.handleInput("\u001b[B");
		component.handleInput("\r");
		expect(readdirSync(join(agentDir, "profiles"))).toContain("work-2.json");
		component.handleInput("\u001b[B");
		component.handleInput("\u001b[B");
		component.handleInput("\r");
		component.handleInput("\r");
		expect(readdirSync(join(agentDir, "profiles")).some((entry) => entry.startsWith("work-2.json.bak-"))).toBe(true);
	});

	it("uses the same selected profile action for keyboard confirmation", () => {
		const onUse = vi.fn<(name: string) => void>();
		const component = workspace(onUse);
		component.handleInput("\r");
		component.handleInput("\r");
		expect(onUse).toHaveBeenCalledWith("personal");
	});
});
