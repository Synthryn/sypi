import type { Api, AssistantMessage, Context, Model } from "@synthryn/sypi-ai";
import { Check } from "typebox/value";
import { sessionCost } from "./session-usage.ts";
import type { ScopedModel } from "./model-resolver.ts";
import type {
	CheapQueryHost,
	CheapQueryRequest,
	CheapQueryResult,
} from "./extensions/types.ts";

const MAX_PROMPT_CHARS = 16_000;
const MAX_SYSTEM_CHARS = 8_000;
const MAX_OUTPUT_CHARS = 4_000;
const MAX_OUTPUT_TOKENS = 512;

export interface CheapQueryHostOptions {
	readonly enabled: () => boolean;
	readonly getAvailableModels: () => Promise<readonly Model<Api>[]>;
	readonly getScopedModels: () => readonly ScopedModel[];
	readonly complete: (
		model: Model<Api>,
		context: Context,
		options: { readonly maxTokens: number; readonly signal?: AbortSignal },
	) => Promise<AssistantMessage>;
	readonly getSignal: () => AbortSignal | undefined;
	readonly getSessionEntries: () => readonly unknown[];
	readonly isUsingOAuth: (provider: string) => boolean;
	readonly readBudgetUsd: () => number | undefined;
	readonly redact: (text: string) => string;
	readonly now?: () => number;
}

function modelKey(model: Model<Api>): string {
	return `${model.provider}\0${model.id}`;
}

function estimatedPrice(model: Model<Api>, isUsingOAuth: (provider: string) => boolean): number {
	if (isUsingOAuth(model.provider)) return 0;
	return model.cost.input + model.cost.output;
}

function chooseModel(
	available: readonly Model<Api>[],
	scoped: readonly ScopedModel[],
	isUsingOAuth: (provider: string) => boolean,
): Model<Api> | undefined {
	const allowed = scoped.length === 0 ? undefined : new Set(scoped.map(({ model }) => modelKey(model)));
	return [...available]
		.filter((model) => model.input.includes("text") && (allowed === undefined || allowed.has(modelKey(model))))
		.sort((left, right) => {
			const cost = estimatedPrice(left, isUsingOAuth) - estimatedPrice(right, isUsingOAuth);
			return cost !== 0 ? cost : modelKey(left).localeCompare(modelKey(right));
		})[0];
}

function signalAborted(signal: AbortSignal | undefined): boolean {
	return signal?.aborted === true;
}

function positiveBudget(value: number | undefined): number | undefined {
	return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
}

function textFrom(message: AssistantMessage): string | undefined {
	const text = message.content
		.filter((content): content is { readonly type: "text"; readonly text: string } => content.type === "text")
		.map((content) => content.text)
		.join("\n")
		.trim();
	return text === "" ? undefined : text;
}

function validRequest(request: CheapQueryRequest): boolean {
	return (
		request.prompt.trim() !== "" &&
		request.prompt.length <= MAX_PROMPT_CHARS &&
		(request.system === undefined || request.system.length <= MAX_SYSTEM_CHARS)
	);
}

function validateAnswer(request: CheapQueryRequest, text: string): string | undefined {
	if (request.schema === undefined) return text.slice(0, MAX_OUTPUT_CHARS);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return undefined;
	}
	return Check(request.schema, parsed) ? JSON.stringify(parsed) : undefined;
}

/** Build a session-owned query host. Extensions can supply content, never transport or credentials. */
export function createCheapQueryHost(options: CheapQueryHostOptions): CheapQueryHost {
	let backgroundCost = 0;
	return async (request): Promise<CheapQueryResult> => {
		if (!options.enabled()) return { status: "unavailable", reason: "disabled" };
		if (!validRequest(request)) return { status: "unavailable", reason: "failed" };
		const signal = options.getSignal();
		if (signalAborted(signal)) return { status: "unavailable", reason: "cancelled" };

		const cap = positiveBudget(options.readBudgetUsd());
		if (cap !== undefined) {
			const spent =
				sessionCost(options.getSessionEntries(), (provider) => options.isUsingOAuth(provider)) ?? 0;
			if (spent + backgroundCost >= cap) return { status: "unavailable", reason: "budget" };
		}

		try {
			const available = await options.getAvailableModels();
			const model = chooseModel(available, options.getScopedModels(), options.isUsingOAuth);
			if (model === undefined) return { status: "unavailable", reason: "provider" };
			const context: Context = {
				...(request.system === undefined ? {} : { systemPrompt: request.system }),
				messages: [{ role: "user", content: request.prompt, timestamp: (options.now ?? Date.now)() }],
			};
			const message = await options.complete(model, context, {
				maxTokens: MAX_OUTPUT_TOKENS,
				...(signal === undefined ? {} : { signal }),
			});
			if (message.stopReason === "aborted" || signalAborted(signal)) {
				return { status: "unavailable", reason: "cancelled" };
			}
			if (message.stopReason === "error") return { status: "unavailable", reason: "failed" };
			if (!options.isUsingOAuth(message.provider)) backgroundCost += message.usage.cost.total;
			const text = textFrom(message);
			if (text === undefined) return { status: "unavailable", reason: "failed" };
			const valid = validateAnswer(request, text);
			if (valid === undefined) return { status: "unavailable", reason: "failed" };
			return { status: "ok", text: options.redact(valid) };
		} catch {
			return signalAborted(signal)
				? { status: "unavailable", reason: "cancelled" }
				: { status: "unavailable", reason: "failed" };
		}
	};
}
