import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	createDiagnosticsBoard,
	diagnosticsWorkspace,
	type DiagnosticsItem,
} from "../src/extension-api.ts";
import type { SelectListTheme } from "@synthryn/sypi-tui";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

describe("package-owned doctor diagnostics", () => {
	const listTheme: SelectListTheme = {
		selectedPrefix: (text) => text,
		selectedText: (text) => text,
		description: (text) => text,
		scrollInfo: (text) => text,
		noMatch: (text) => text,
	};

	it("owns the state projection and interactive workspace outside the root extension", () => {
		expect(existsSync(join(ROOT, "extensions/sypi-doctor/settings.ts"))).toBe(false);
		expect(existsSync(join(ROOT, "extensions/sypi-doctor/settings-board.ts"))).toBe(false);
		expect(existsSync(join(ROOT, "packages/coding-agent/src/core/doctor-diagnostics.ts"))).toBe(
			true,
		);
		expect(
			existsSync(
				join(
					ROOT,
					"packages/coding-agent/src/modes/interactive/components/doctor-diagnostics-workspace.ts",
				),
			),
		).toBe(true);
	});

	it("projects health and next actions without extension-private types", () => {
		const workspace = diagnosticsWorkspace({
			overall: "warn",
			generatedAt: 1,
			probes: [
				{
					id: "auth",
					title: "provider auth",
					health: "warn",
					summary: "sign-in needed",
					detail: ["next: authenticate a provider"],
				},
			],
		});

		expect(workspace.groups[0]?.rows[0]).toMatchObject({
			severity: "warn",
			label: "warning",
			nextAction: "next: authenticate a provider",
		});
	});

	it("paints health states and keeps the empty result usable at narrow widths", () => {
		const paintHealth = (health: "ok" | "warn" | "fail", text: string): string => {
			const color = health === "ok" ? "32" : health === "warn" ? "33" : "31";
			return `\x1b[${color}m${text}\x1b[0m`;
		};
		const items: readonly DiagnosticsItem[] = [
			{ value: "runtime", label: "Runtime", severity: "ok", detail: [] },
			{ value: "connectivity", label: "Connectivity", severity: "warn", detail: [] },
			{ value: "workspace", label: "Workspace", severity: "fail", detail: [] },
		];
		const board = createDiagnosticsBoard(items, () => [], listTheme, () => {}, undefined, paintHealth);
		const rendered = board.render(80).join("\n");
		expect(rendered).toContain("\x1b[32mok\x1b[0m");
		expect(rendered).toContain("\x1b[33mwarning\x1b[0m");
		expect(rendered).toContain("\x1b[31mfailed\x1b[0m");

		const empty = createDiagnosticsBoard([], () => [], listTheme, () => {});
		const narrow = empty.render(24).join("\n");
		expect(narrow).toContain("No checks reported");
		expect(narrow).toContain("Recheck diagnostics");
	});
});
