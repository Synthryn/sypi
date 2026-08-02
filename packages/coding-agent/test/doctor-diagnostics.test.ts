import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { diagnosticsWorkspace } from "../src/extension-api.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

describe("package-owned doctor diagnostics", () => {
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
});
