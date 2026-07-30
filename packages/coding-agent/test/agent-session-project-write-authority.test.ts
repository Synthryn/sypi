import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ProjectWriteAuthorityRequest,
	ProjectWriteConsentProvider,
} from "../src/core/project-write-authority.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

const PATCH = [
	"*** Begin Patch",
	"*** Update File: target.txt",
	"@@",
	"-before",
	"+after",
	"*** End Patch",
].join("\n");

function model(harness: Harness, id: string) {
	const found = harness.getModel(id);
	if (!found) throw new Error(`missing test model ${id}`);
	return found;
}

describe("AgentSession project-write authority", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("keeps core apply_patch unavailable without an explicit consent provider", async () => {
		const harness = await createHarness({ models: [{ id: "codex-test" }] });
		harnesses.push(harness);

		expect(harness.session.getToolDefinition("apply_patch")).toBeUndefined();
		expect(harness.session.getActiveToolNames()).not.toContain("apply_patch");
	});

	it("tracks model selection without widening a tool set changed elsewhere", async () => {
		const consent: ProjectWriteConsentProvider = { authorize: () => ({ outcome: "allow" }) };
		const harness = await createHarness({
			models: [{ id: "claude-test" }, { id: "codex-test" }],
			projectWriteAuthority: consent,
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
			projectWriteAuthority: { authorize: () => ({ outcome: "allow" }) },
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

	it("uses session-owned cwd and trust and cannot be bypassed by a duplicate extension tool", async () => {
		const requests: ProjectWriteAuthorityRequest[] = [];
		const authorize = vi.fn((request: ProjectWriteAuthorityRequest) => {
			requests.push(request);
			return { outcome: "reject" as const, reason: "project write denied" };
		});
		const harness = await createHarness({
			models: [{ id: "codex-test" }],
			projectWriteAuthority: { authorize },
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
		harness.settingsManager.setProjectTrusted(false);
		const target = join(harness.tempDir, "target.txt");
		await writeFile(target, "before\n");

		const tool = harness.session.getToolDefinition("apply_patch");
		if (!tool) throw new Error("missing core apply_patch tool");
		const result = await tool.execute("patch-1", { patch: PATCH }, undefined, undefined, undefined as never);

		expect(result).toMatchObject({ isError: true });
		const text = result.content.find((part): part is { type: "text"; text: string } => part.type === "text");
		expect(text?.text).toBe("project write denied");
		expect(await readFile(target, "utf8")).toBe("before\n");
		expect(authorize).toHaveBeenCalledOnce();
		expect(requests[0]).toMatchObject({
			projectRoot: harness.tempDir,
			projectTrusted: false,
			relativePath: "target.txt",
		});
		expect(requests[0]?.canonicalProjectRoot).toBe(await realpath(harness.tempDir));
	});
});
