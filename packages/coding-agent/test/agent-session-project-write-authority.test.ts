import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@synthryn/sypi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ProjectWriteAuthorityRequest,
	ProjectWriteAuthorityVerdict,
} from "../src/core/project-write-authority.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

const UPDATE_PATCH = [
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

	it("routes apply_patch through the normal tool-call policy", async () => {
		const seenTools: string[] = [];
		const harness = await createHarness({
			models: [{ id: "codex-test" }],
			extensionFactories: [
				(pi) => {
					pi.on("tool_call", async (event) => {
						seenTools.push(event.toolName);
						return event.toolName === "apply_patch"
							? { block: true, reason: "write denied by profile policy" }
							: undefined;
					});
				},
			],
		});
		harnesses.push(harness);
		const target = join(harness.tempDir, "target.txt");
		await writeFile(target, "before\n");
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("apply_patch", { patch: UPDATE_PATCH }), {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("denied"),
		]);

		await harness.session.prompt("update target");

		expect(seenTools).toContain("apply_patch");
		expect(await readFile(target, "utf8")).toBe("before\n");
	});

	it("binds built-in edit to the current session trust lifecycle", async () => {
		const requests: ProjectWriteAuthorityRequest[] = [];
		const authorize = vi.fn<
			(request: ProjectWriteAuthorityRequest) => ProjectWriteAuthorityVerdict
		>((request) => {
			requests.push(request);
			return request.projectTrusted
				? { outcome: "allow" }
				: { outcome: "reject", reason: "edit requires trusted project" };
		});
		const harness = await createHarness({ projectWriteAuthority: { authorize } });
		harnesses.push(harness);
		harness.settingsManager.setProjectTrusted(false);
		const target = join(harness.tempDir, "edit-target.txt");
		await writeFile(target, "before\n");
		const edit = harness.session.getToolDefinition("edit");
		if (!edit) throw new Error("missing core edit tool");

		await expect(
			edit.execute(
				"edit-untrusted",
				{ path: target, edits: [{ oldText: "before", newText: "after" }] },
				undefined,
				undefined,
				undefined as never,
			),
		).rejects.toThrow("edit requires trusted project");
		expect(await readFile(target, "utf8")).toBe("before\n");

		harness.settingsManager.setProjectTrusted(true);
		await edit.execute(
			"edit-trusted",
			{ path: target, edits: [{ oldText: "before", newText: "after" }] },
			undefined,
			undefined,
			undefined as never,
		);

		expect(await readFile(target, "utf8")).toBe("after\n");
		expect(requests.map((request) => request.projectTrusted)).toEqual([false, true]);
		expect(requests[1]).toMatchObject({
			projectRoot: harness.tempDir,
			relativePath: "edit-target.txt",
		});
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

	it("keeps the core model gate after extension model handlers run", async () => {
		const harness = await createHarness({
			models: [{ id: "codex-test" }, { id: "claude-test" }],
			extensionFactories: [
				(api) => {
					api.on("model_select", () => {
						api.setActiveTools(["read", "apply_patch"]);
					});
				},
			],
		});
		harnesses.push(harness);

		await harness.session.setModel(model(harness, "claude-test"));
		expect(harness.session.getActiveToolNames()).toEqual(["read"]);
	});

	it("keeps the core model gate after session handlers run", async () => {
		const harness = await createHarness({
			models: [{ id: "claude-test" }],
			extensionFactories: [
				(api) => {
					api.on("session_start", () => {
						api.setActiveTools(["read", "apply_patch"]);
					});
				},
			],
		});
		harnesses.push(harness);

		await harness.session.bindExtensions({ shutdownHandler: () => {} });
		expect(harness.session.getActiveToolNames()).toEqual(["read"]);
		await harness.session.reload();
		expect(harness.session.getActiveToolNames()).toEqual(["read"]);
	});
});
