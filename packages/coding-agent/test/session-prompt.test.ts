import { describe, expect, it } from "vitest";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE } from "../src/core/session-style.ts";
import { composeSessionPrompt } from "../src/core/session-prompt.ts";

describe("composeSessionPrompt", () => {
	it("restores missing default style policy to an existing core prompt without duplication", () => {
		const current = "host\n\nsypi:\n- Intent: state assumptions when uncertain; surface tradeoffs instead of silently picking.";

		const prompt = composeSessionPrompt(current, "codex-test");

		expect(prompt).toContain(TERSE_OUTPUT_RULE);
		expect(prompt).toContain(MINIMAL_SOLUTION_RULE);
		expect(prompt.split(TERSE_OUTPUT_RULE)).toHaveLength(2);
		expect(prompt.split(MINIMAL_SOLUTION_RULE)).toHaveLength(2);
	});

	it("does not restore a style block a profile explicitly disables", () => {
		const current = "host\n\nsypi:\n- Intent: state assumptions when uncertain; surface tradeoffs instead of silently picking.";

		const prompt = composeSessionPrompt(current, "codex-test", {
			guidelines: true,
			docs: false,
			terseOutput: false,
			minimalSolution: true,
		});

		expect(prompt).not.toContain(TERSE_OUTPUT_RULE);
		expect(prompt).toContain(MINIMAL_SOLUTION_RULE);
	});
});
