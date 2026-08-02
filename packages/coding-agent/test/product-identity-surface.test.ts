import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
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
const INHERITED_PRODUCT_PROSE =
	/\bPi\b|(?<!sy)pi-coding-agent|pi-mono|earendil-works\/pi(?:-mono)?|badlogic\/pi|`pi(?:\s|`)|\bpi\s+--/u;
const PROJECT_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const PROSE_ROOTS = ["core", "extensions", "packages", "site", "scripts"] as const;
const PROSE_SUFFIXES = [".ts", ".tsx", ".js", ".mjs", ".md"] as const;
const ROOT_TEST_CONFIGS = ["vitest.config.ts", "vitest.natives.config.ts"] as const;

function proseFiles(directory: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(directory, { withFileTypes: true }).toSorted((a, b) =>
		a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
	)) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			if (!["dist", "node_modules", "test", "tests", "vendor"].includes(entry.name)) {
				files.push(...proseFiles(path));
			}
			continue;
		}
		if (
			PROSE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix)) &&
			!entry.name.endsWith(".test.ts") &&
			entry.name !== "test.ts" &&
			entry.name !== "CHANGELOG.md"
		) {
			files.push(path);
		}
	}
	return files;
}

function sourceComments(source: string): string {
	let block = false;
	return source
		.split("\n")
		.map((line) => {
			const trimmed = line.trimStart();
			if (block) {
				if (trimmed.includes("*/")) block = false;
				return trimmed;
			}
			const blockStart = trimmed.indexOf("/*");
			if (blockStart >= 0) {
				if (!trimmed.slice(blockStart + 2).includes("*/")) block = true;
				return trimmed.slice(blockStart);
			}
			const lineStart = trimmed.indexOf("//");
			return lineStart >= 0 ? trimmed.slice(lineStart) : "";
		})
		.join("\n");
}

describe("product identity surfaces", () => {
	test("keeps shipped CLI, TUI, help, and error text SyPi-only", () => {
		for (const surface of SURFACES) {
			const text = readFileSync(new URL(surface, import.meta.url), "utf8");
			expect(text, surface).not.toMatch(INHERITED_PRODUCT_IDENTITY);
		}
	});

	test("keeps shipped documentation and source comments SyPi-only", () => {
		const violations: string[] = [];
		for (const root of PROSE_ROOTS) {
			for (const path of proseFiles(join(PROJECT_ROOT, root))) {
				const source = readFileSync(path, "utf8");
				const prose = path.endsWith(".md") ? source : sourceComments(source);
				if (INHERITED_PRODUCT_PROSE.test(prose)) {
					violations.push(relative(PROJECT_ROOT, path));
				}
			}
		}
		expect(violations).toEqual([]);
	});

	test("keeps test runtime environment variables SyPi-only", () => {
		for (const path of ROOT_TEST_CONFIGS) {
			const source = readFileSync(join(PROJECT_ROOT, path), "utf8");
			expect(source, path).toContain("SYPI_OFFLINE");
			expect(source, path).not.toMatch(/\bPI_OFFLINE\b/u);
		}
	});
});
