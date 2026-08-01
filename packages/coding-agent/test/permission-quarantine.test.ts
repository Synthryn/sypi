import { describe, expect, it } from "vitest";
import {
	highRiskEgress,
	isUntrustedSource,
	quarantineReason,
} from "../src/core/permission-quarantine.ts";
import { normalize } from "../src/core/permission-command-guard.ts";

describe("permission quarantine classification", () => {
	it("recognizes untrusted sources only outside project trust", () => {
		expect(isUntrustedSource("web")).toBe(true);
		expect(isUntrustedSource("mcp__mail__list")).toBe(true);
		expect(isUntrustedSource("read", { projectTrusted: false })).toBe(true);
		expect(isUntrustedSource("read", { projectTrusted: true })).toBe(false);
	});

	it("fails closed for high-risk egress and leaves local work open", () => {
		expect(highRiskEgress({ tool: "bash", command: "git push origin main" }, normalize("git push origin main"))).toContain("git push");
		expect(highRiskEgress({ tool: "bash", command: "node -e x" }, normalize("node -e x"))).toContain("inline-script");
		expect(highRiskEgress({ tool: "bash", command: "npm test" }, normalize("npm test"))).toBeUndefined();
		expect(highRiskEgress({ tool: "mcp__slack__postMessage" }, [])).toContain("MCP");
	});

	it("preserves quarantine remedy wording", () => {
		expect(quarantineReason("network egress via `curl`", "web")).toContain("/permissions rearm");
	});
});
