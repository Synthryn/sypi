import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const SURFACES = [
	"../src/cli/credential-print.ts",
	"../src/cli/config-selector.ts",
	"../src/package-manager-cli.ts",
	"../src/modes/print-mode.ts",
	"../src/modes/interactive/external-editor.ts",
	"../src/modes/interactive/interactive-mode.ts",
	"../src/utils/clipboard-image.ts",
	"../src/utils/pi-user-agent.ts",
	"../src/core/session-manager.ts",
	"../src/core/tools/bash.ts",
	"../src/core/tools/output-accumulator.ts",
] as const;

const INHERITED_PRODUCT_IDENTITY = /\bpi\b|\.pi\b|earendil-works|mariozechner/iu;

describe("product identity surfaces", () => {
	test("keeps shipped CLI, TUI, help, and error text SyPi-only", () => {
		for (const surface of SURFACES) {
			const text = readFileSync(new URL(surface, import.meta.url), "utf8");
			expect(text, surface).not.toMatch(INHERITED_PRODUCT_IDENTITY);
		}
	});
});
