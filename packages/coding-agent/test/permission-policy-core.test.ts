import { describe, expect, it } from "vitest";
import {
	inspectCommand as inspectCompatibilityCommand,
	normalize as normalizeCompatibilityCommand,
} from "../../../extensions/sypi-permissions/guard.ts";
import {
	inspectCommand as inspectPublicCommand,
	normalize as normalizePublicCommand,
} from "@synthryn/sypi-coding-agent";
import {
	evaluate as evaluateCompatibilityRules,
	ruleMatches as compatibilityRuleMatches,
} from "../../../core/perm-client.ts";
import { inspectCommand, normalize } from "../src/core/permission-command-guard.ts";
import { evaluate, ruleMatches, type PermissionRule } from "../src/core/permission-rules.ts";

describe("core permission policy ownership", () => {
	it("keeps root ruleset imports as references to the package implementation", () => {
		expect(evaluateCompatibilityRules).toBe(evaluate);
		expect(compatibilityRuleMatches).toBe(ruleMatches);

		const rules: PermissionRule[] = [
			{ action: "deny", tool: "bash", command: "git push" },
			{ action: "allow", path: "**/*.ts" },
		];
		expect(evaluate(rules, { tool: "bash", command: "git push origin main" })).toBe("deny");
		expect(evaluate(rules, { tool: "read", path: "src/core/index.ts" })).toBe("allow");
		expect(evaluate(rules, { tool: "read", path: "README.md" })).toBe("ask");
	});

	it("exposes the extension guard through the package seam", () => {
		expect(inspectCompatibilityCommand).toBe(inspectPublicCommand);
		expect(normalizeCompatibilityCommand).toBe(normalizePublicCommand);
		expect(inspectPublicCommand("rm -rf /", {}).map((hit) => hit.id)).toContain(
			"rm-recursive-force",
		);
		expect(inspectPublicCommand("rm -rf ./dist", {})).toEqual([]);
	});
});
