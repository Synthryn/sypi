import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./suite/harness.ts";

describe("AgentSession package subagent registration", () => {
	let harness: Harness | undefined;

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	it("registers and executes the built-in agent tool without an extension", async () => {
		const calls: string[] = [];
		harness = await createHarness({
			subagentToolAdapter: {
				catalog: " Agents: reviewer — Reviews diffs.",
				async execute(params, _ctx, signal) {
					calls.push(`${params.op}:${String(signal?.aborted)}`);
					return {
						content: [{ type: "text", text: "no active agents" }],
						details: { op: params.op, count: 0 },
					};
				},
			},
		});

		expect(harness.session.getActiveToolNames()).toContain("agent");
		const definition = harness.session.getToolDefinition("agent");
		expect(definition?.description).toContain("Agents: reviewer — Reviews diffs.");
		const result = await definition?.execute("call", { op: "list" }, undefined, () => {}, {} as never);

		expect(result?.content).toEqual([{ type: "text", text: "no active agents" }]);
		expect(calls).toEqual(["list:undefined"]);
	});

	it("keeps the package agent tool after an extension-free reload", async () => {
		harness = await createHarness({
			subagentToolAdapter: {
				async execute(params) {
					return {
						content: [{ type: "text", text: params.op }],
						details: { op: params.op },
					};
				},
			},
		});

		await harness.session.reload();

		expect(harness.session.getActiveToolNames()).toContain("agent");
		expect(harness.session.getToolDefinition("agent")?.name).toBe("agent");
	});
});
