import { describe, expect, it } from "vitest";
import { describeSubagentCatalogMiss, toSubagentProfile } from "../src/index.ts";

describe("subagent facade", () => {
	it("reports an unavailable model without probing a host catalog", () => {
		expect(describeSubagentCatalogMiss("example/model")).toBe(
			'model "example/model" not found in the shipped snapshot',
		);
	});

	it("projects only valid child-prompt style switches from the effective profile", () => {
		expect(
			toSubagentProfile({
				name: "work",
				body: { style: { terseOutput: false, minimalSolution: "invalid" }, future: true },
			}),
		).toEqual({
			name: "work",
			body: { style: { terseOutput: false, minimalSolution: "invalid" }, future: true },
			style: { terseOutput: false },
		});
	});
});
