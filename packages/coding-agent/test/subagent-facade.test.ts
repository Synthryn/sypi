import { describe, expect, it } from "vitest";
import { describeSubagentCatalogMiss } from "../src/index.ts";

describe("subagent facade", () => {
	it("reports an unavailable model without probing a host catalog", () => {
		expect(describeSubagentCatalogMiss("example/model")).toBe(
			'model "example/model" not found in the shipped snapshot',
		);
	});
});
