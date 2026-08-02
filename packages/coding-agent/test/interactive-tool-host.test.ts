import { describe, expect, it } from "vitest";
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
			await new Promise<void>((resolve) => signal.addEventListener("abort", resolve, { once: true }));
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
