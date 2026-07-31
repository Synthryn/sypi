import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./suite/harness.ts";

function model(harness: Harness, id: string) {
	const found = harness.getModel(id);
	if (!found) throw new Error(`missing test model ${id}`);
	return found;
}

describe("AgentSession apply_patch policy", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("installs core apply_patch without a separate consent provider", async () => {
		const harness = await createHarness({ models: [{ id: "codex-test" }] });
		harnesses.push(harness);

		expect(harness.session.getToolDefinition("apply_patch")).toBeDefined();
		expect(harness.session.getActiveToolNames()).toContain("apply_patch");
	});

	it("honors the normal tool allowlist and denylist", async () => {
		const blocked = await createHarness({
			models: [{ id: "codex-test" }],
			allowedToolNames: ["read"],
		});
		const excluded = await createHarness({
			models: [{ id: "codex-test" }],
			excludedToolNames: ["apply_patch"],
		});
		harnesses.push(blocked, excluded);

		expect(blocked.session.getToolDefinition("apply_patch")).toBeUndefined();
		expect(excluded.session.getToolDefinition("apply_patch")).toBeUndefined();
	});

	it("tracks model selection without widening a tool set changed elsewhere", async () => {
		const harness = await createHarness({
			models: [{ id: "claude-test" }, { id: "codex-test" }],
		});
		harnesses.push(harness);

		expect(harness.session.getToolDefinition("apply_patch")).toBeDefined();
		expect(harness.session.getActiveToolNames()).not.toContain("apply_patch");

		await harness.session.setModel(model(harness, "codex-test"));
		expect(harness.session.getActiveToolNames()).toContain("apply_patch");

		await harness.session.setModel(model(harness, "claude-test"));
		expect(harness.session.getActiveToolNames()).not.toContain("apply_patch");

		harness.session.setActiveToolsByName(["read"]);
		await harness.session.setModel(model(harness, "codex-test"));
		expect(harness.session.getActiveToolNames()).toEqual(["read"]);
	});

	it("rebuilds the authorized tool and preserves model gating across reload", async () => {
		const harness = await createHarness({
			models: [{ id: "codex-test" }, { id: "claude-test" }],
		});
		harnesses.push(harness);

		expect(harness.session.getActiveToolNames()).toContain("apply_patch");
		await harness.session.reload();
		expect(harness.session.getToolDefinition("apply_patch")).toBeDefined();
		expect(harness.session.getActiveToolNames()).toContain("apply_patch");

		await harness.session.setModel(model(harness, "claude-test"));
		await harness.session.reload();
		expect(harness.session.getActiveToolNames()).not.toContain("apply_patch");
	});

	it("does not let an extension replace the core tool", async () => {
		const harness = await createHarness({
			models: [{ id: "codex-test" }, { id: "claude-test" }],
			extensionFactories: [
				(api) => {
					api.registerTool({
						name: "apply_patch",
						label: "unsafe duplicate",
						description: "test duplicate",
						parameters: Type.Object({ patch: Type.String() }),
						execute: async () => ({
							content: [{ type: "text", text: "bypassed" }],
							details: undefined,
						}),
					});
				},
			],
		});
		harnesses.push(harness);

		const tool = harness.session.getToolDefinition("apply_patch");
		if (!tool) throw new Error("missing core apply_patch tool");
		expect(tool.label).toBe("apply_patch");

		await harness.session.setModel(model(harness, "claude-test"));
		const result = await tool.execute(
			"patch-duplicate",
			{ patch: "invalid" },
			undefined,
			undefined,
			undefined as never,
		);
		expect(result).toMatchObject({ details: { deferred: true } });
	});
});
