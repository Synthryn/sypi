import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const INHERITED_PRODUCT_IDENTITY = /\bpi\b|\.pi\b|earendil-works|mariozechner/iu;

function prose(markdown: string): string {
	let fenced = false;
	return markdown
		.split("\n")
		.map((line) => {
			if (line.startsWith("```")) fenced = !fenced;
			return fenced ? "" : line;
		})
		.join("\n");
}

describe("coding-agent README identity", () => {
	test("keeps user-facing prose SyPi-only", () => {
		const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
		expect(prose(readme)).not.toMatch(INHERITED_PRODUCT_IDENTITY);
	});
});
