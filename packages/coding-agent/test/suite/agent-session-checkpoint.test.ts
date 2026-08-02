import type { AgentTool } from "@synthryn/sypi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@synthryn/sypi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import type {
	CheckpointSnapshotFailureDiagnostic,
	CheckpointStorePort,
} from "../../src/core/checkpoint-lifecycle.ts";
import { CHECKPOINT_SESSION_ENTRY_TYPE } from "../../src/core/checkpoint-session.ts";
import { createHarness, type Harness } from "./harness.ts";

function checkpointStore(triggers: string[]): CheckpointStorePort {
	let next = 0;
	return {
		snapshot: async (trigger) => {
			triggers.push(trigger);
			next += 1;
			return { kind: "committed", commit: `commit-${next}`, files: 1 };
		},
		head: async () => undefined,
		label: async () => undefined,
		list: async () => [],
		resolveRef: async () => undefined,
		restoreFiles: async () => 0,
		restoreFile: async () => ({ kind: "missing" }),
	};
}

function checkpointHost(triggers: string[]) {
	return {
		run: async () => ({ code: 0, stdout: "", stderr: "" }),
		config: () => ({ listLimit: 20, execOutputClamp: 500 }),
		createStore: () => checkpointStore(triggers),
	};
}

function failingCheckpointHost(diagnostics: CheckpointSnapshotFailureDiagnostic[]) {
	return {
		run: async () => ({ code: 0, stdout: "", stderr: "" }),
		config: () => ({ listLimit: 20, execOutputClamp: 500 }),
		onSnapshotFailure: (diagnostic: CheckpointSnapshotFailureDiagnostic) => diagnostics.push(diagnostic),
		createStore: (): CheckpointStorePort => ({
			snapshot: async () => {
				throw new Error("checkpoint storage unavailable");
			},
			head: async () => undefined,
			label: async () => undefined,
			list: async () => [],
			resolveRef: async () => undefined,
			restoreFiles: async () => 0,
			restoreFile: async () => ({ kind: "missing" }),
		}),
	};
}

describe("AgentSession checkpoint lifecycle", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("records core turn and successful final tool snapshots without extensions", async () => {
		const triggers: string[] = [];
		const write: AgentTool = {
			name: "write",
			label: "Write",
			description: "writes for checkpoint coverage",
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "written" }], details: undefined }),
		};
		const harness = await createHarness({
			tools: [write],
		checkpointHost: {
			...checkpointHost(triggers),
		},
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("write", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("write");

		expect(triggers).toEqual(["turn start", "write", "turn start"]);
		expect(
			harness.sessionManager
				.getEntries()
				.filter((entry) => entry.type === "custom" && entry.customType === CHECKPOINT_SESSION_ENTRY_TYPE)
				.map((entry) => entry.data),
		).toEqual([
			{ commit: "commit-1", trigger: "turn start" },
			{ commit: "commit-2", trigger: "write", entryId: expect.any(String) },
			{ commit: "commit-3", trigger: "turn start", entryId: expect.any(String) },
		]);
	});

	it("keeps one lifecycle across reload without extension handlers", async () => {
		const triggers: string[] = [];
		const harness = await createHarness({ checkpointHost: checkpointHost(triggers) });
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second")]);

		await harness.session.prompt("first");
		await harness.session.reload();
		await harness.session.prompt("second");

		expect(triggers).toEqual(["turn start", "turn start"]);
	});

	it("reports automatic snapshot failures while the extension-free loop completes", async () => {
		const diagnostics: CheckpointSnapshotFailureDiagnostic[] = [];
		const write: AgentTool = {
			name: "write",
			label: "Write",
			description: "writes for checkpoint failure coverage",
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "written" }], details: undefined }),
		};
		const harness = await createHarness({ tools: [write], checkpointHost: failingCheckpointHost(diagnostics) });
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage([fauxToolCall("write", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await expect(harness.session.prompt("write")).resolves.toBeUndefined();

		expect(harness.eventsOfType("checkpoint_snapshot_failed").map((event) => ({
			trigger: event.diagnostic.trigger,
			message: event.diagnostic.error.message,
		}))).toEqual([
			{ trigger: "turn start", message: "checkpoint storage unavailable" },
			{ trigger: "write", message: "checkpoint storage unavailable" },
			{ trigger: "turn start", message: "checkpoint storage unavailable" },
		]);
		expect(diagnostics).toHaveLength(3);
	});
});
