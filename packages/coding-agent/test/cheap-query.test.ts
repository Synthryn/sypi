import type { Api, AssistantMessage, Model } from "@synthryn/sypi-ai";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import { createCheapQueryHost, type CheapQueryHostOptions } from "../src/core/cheap-query.ts";

function model(provider: string, id: string, price: number): Model<Api> {
	return {
		id,
		name: id,
		api: "openai-completions",
		provider,
		baseUrl: "https://host-owned.invalid",
		reasoning: false,
		input: ["text"],
		cost: { input: price, output: price, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 16_000,
		maxTokens: 2_000,
	};
}

function answer(selected: Model<Api>, text: string, cost = 0): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: selected.api,
		provider: selected.provider,
		model: selected.id,
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
		},
		stopReason: "stop",
		timestamp: 1,
	};
}

function options(overrides: Partial<CheapQueryHostOptions> = {}): CheapQueryHostOptions {
	const available = [model("paid", "cheap", 0.1), model("paid", "expensive", 10)];
	return {
		enabled: () => true,
		getAvailableModels: async () => available,
		getScopedModels: () => [],
		complete: async (selected) => answer(selected, "ok"),
		getSignal: () => undefined,
		getSessionEntries: () => [],
		isUsingOAuth: () => false,
		readBudgetUsd: () => undefined,
		redact: (text) => text,
		now: () => 1,
		...overrides,
	};
}

describe("host-owned cheap query", () => {
	it("refuses when host network policy disables background queries", async () => {
		const complete = vi.fn<CheapQueryHostOptions["complete"]>();
		const query = createCheapQueryHost(options({ enabled: () => false, complete }));

		expect(await query({ prompt: "classify" })).toEqual({ status: "unavailable", reason: "disabled" });
		expect(complete).not.toHaveBeenCalled();
	});

	it("returns a coarse provider result when no configured scoped model exists", async () => {
		const scoped = model("paid", "not-available", 0);
		const query = createCheapQueryHost(
			options({ getScopedModels: () => [{ model: scoped }], complete: vi.fn() }),
		);

		expect(await query({ prompt: "classify" })).toEqual({ status: "unavailable", reason: "provider" });
	});

	it("selects the cheapest live scoped model and owns token, cancellation, and transport inputs", async () => {
		const cheap = model("paid", "cheap", 0.1);
		const expensive = model("paid", "expensive", 10);
		const complete = vi.fn<CheapQueryHostOptions["complete"]>(async (selected) => answer(selected, "done"));
		const signal = new AbortController().signal;
		const query = createCheapQueryHost(
			options({
				getAvailableModels: async () => [expensive, cheap],
				getScopedModels: () => [{ model: expensive }, { model: cheap }],
				complete,
				getSignal: () => signal,
			}),
		);

		expect(await query({ prompt: "classify", system: "return one word" })).toEqual({
			status: "ok",
			text: "done",
		});
		expect(complete).toHaveBeenCalledWith(
			cheap,
			{
				systemPrompt: "return one word",
				messages: [{ role: "user", content: "classify", timestamp: 1 }],
			},
			{ maxTokens: 512, signal },
		);
	});

	it("refuses before provider access when live session spend reaches the profile cap", async () => {
		const complete = vi.fn<CheapQueryHostOptions["complete"]>();
		const query = createCheapQueryHost(
			options({
				readBudgetUsd: () => 1,
				getSessionEntries: () => [
					{
						type: "message",
						message: {
							role: "assistant",
							provider: "paid",
							model: "main",
							usage: { cost: { total: 1 } },
						},
					},
				],
				complete,
			}),
		);

		expect(await query({ prompt: "classify" })).toEqual({ status: "unavailable", reason: "budget" });
		expect(complete).not.toHaveBeenCalled();
	});

	it("accounts background calls against later calls", async () => {
		const selected = model("paid", "cheap", 0.1);
		const query = createCheapQueryHost(
			options({
				getAvailableModels: async () => [selected],
				readBudgetUsd: () => 0.5,
				complete: async () => answer(selected, "done", 0.5),
			}),
		);

		expect(await query({ prompt: "first" })).toMatchObject({ status: "ok" });
		expect(await query({ prompt: "second" })).toEqual({ status: "unavailable", reason: "budget" });
	});

	it("binds host cancellation and never starts an aborted request", async () => {
		const controller = new AbortController();
		controller.abort();
		const complete = vi.fn<CheapQueryHostOptions["complete"]>();
		const query = createCheapQueryHost(
			options({ getSignal: () => controller.signal, complete }),
		);

		expect(await query({ prompt: "classify" })).toEqual({ status: "unavailable", reason: "cancelled" });
		expect(complete).not.toHaveBeenCalled();
	});

	it("validates structured output and redacts text before crossing the extension boundary", async () => {
		const selected = model("paid", "cheap", 0.1);
		const secret = "sk-ant-abcdefghijklmnopqrstuvwxyz";
		const query = createCheapQueryHost(
			options({
				getAvailableModels: async () => [selected],
				complete: async () => answer(selected, JSON.stringify({ verdict: secret })),
				redact: (text) => text.replace(secret, "[redacted]"),
			}),
		);

		const result = await query({
			prompt: "classify",
			schema: Type.Object({ verdict: Type.String() }),
		});
		expect(result).toEqual({ status: "ok", text: '{"verdict":"[redacted]"}' });
		expect(JSON.stringify(result)).not.toContain(secret);
		expect(JSON.stringify(result)).not.toContain(selected.provider);
	});

	it("projects provider failures to one non-sensitive reason", async () => {
		const query = createCheapQueryHost(
			options({
				complete: async () => {
					throw new Error("credential provider-secret rejected by https://private.invalid");
				},
			}),
		);

		const result = await query({ prompt: "classify" });
		expect(result).toEqual({ status: "unavailable", reason: "failed" });
		expect(JSON.stringify(result)).not.toContain("provider-secret");
		expect(JSON.stringify(result)).not.toContain("private.invalid");
	});
});
