import { describe, expect, it } from "vitest";
import { createSubagentToolDefinition } from "../src/core/tools/subagent.ts";
import { createInteractiveToolRegistration } from "../src/core/interactive-tool-host.ts";

describe("InteractiveToolRegistration", () => {
	it("installs each interactive definition once", () => {
		const registration = createInteractiveToolRegistration();
		const installed: string[] = [];

		expect(registration.register("ask_user", () => installed.push("ask_user"))).toBe(true);
		expect(registration.register("ask_user", () => installed.push("duplicate"))).toBe(false);
		expect(registration.register("agent", () => installed.push("agent"))).toBe(true);
		expect(installed).toEqual(["ask_user", "agent"]);
	});

	it("cancels a live tool before replacing its session generation", async () => {
		const registration = createInteractiveToolRegistration();
		await registration.start("first");
		let cancelled = false;
		const pending = registration.run("ask_user", async (signal) => {
			await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
			cancelled = signal.aborted;
		});

		const replacement = await registration.start("reload");
		await pending;

		expect(cancelled).toBe(true);
		expect(replacement.generation).toBe(2);
	});

	it("cancels a live tool during shutdown and honors an execution abort", async () => {
		const registration = createInteractiveToolRegistration();
		await registration.start("live");
		const controller = new AbortController();
		const pending = registration.run(
			"agent",
			async (signal) => new Promise<boolean>((resolve) => signal.addEventListener("abort", () => resolve(signal.aborted), { once: true })),
			controller.signal,
		);
		controller.abort();

		expect(await pending).toBe(true);
		const receipt = await registration.shutdown();
		expect(receipt?.cancelled.tool).toBe(0);
	});
});

describe("createSubagentToolDefinition", () => {
	it("keeps the agent schema and routes execution through its adapter", async () => {
		const controller = new AbortController();
		const context = {} as never;
		let receivedSignal: AbortSignal | undefined;
		const definition = createSubagentToolDefinition({
			catalog: " Agents: reviewer — Reviews diffs.",
			async execute(params, receivedContext, signal) {
				expect(receivedContext).toBe(context);
				receivedSignal = signal;
				return {
					content: [{ type: "text", text: params.op }],
					details: { op: params.op },
				};
			},
		});

		expect(definition.name).toBe("agent");
		expect(definition.description).toContain("Agents: reviewer — Reviews diffs.");
		expect(definition.parameters.properties.op.anyOf).toHaveLength(9);
		const result = await definition.execute(
			"call",
			{ op: "list" },
			controller.signal,
			() => {},
			context,
		);
		const [content] = result.content;
		expect(content?.type).toBe("text");
		if (content?.type === "text") {
			expect(content.text).toBe("list");
		}
		expect(receivedSignal).toBe(controller.signal);
	});
});
