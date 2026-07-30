export interface SessionTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export function assistantUsageMessage(
	entry: unknown,
): { record: Record<string, unknown>; usage: Record<string, unknown> } | undefined {
	if (typeof entry !== "object" || entry === null) return undefined;
	const record = entry as Record<string, unknown>;
	if (record["type"] !== "message") return undefined;
	const message = record["message"];
	if (typeof message !== "object" || message === null) return undefined;
	const msg = message as Record<string, unknown>;
	if (msg["role"] !== "assistant") return undefined;
	const usage = msg["usage"];
	if (typeof usage !== "object" || usage === null) return undefined;
	return { record: msg, usage: usage as Record<string, unknown> };
}

/** Sum assistant-message token usage across session entries. */
export function sessionTotals(entries: readonly unknown[]): SessionTotals | undefined {
	let input = 0;
	let output = 0;
	let cacheRead = 0;
	let cacheWrite = 0;
	let seen = false;
	for (const entry of entries) {
		const message = assistantUsageMessage(entry);
		if (message === undefined) continue;
		const usage = message.usage;
		if (typeof usage["input"] === "number") input += usage["input"];
		if (typeof usage["output"] === "number") output += usage["output"];
		if (typeof usage["cacheRead"] === "number") cacheRead += usage["cacheRead"];
		if (typeof usage["cacheWrite"] === "number") cacheWrite += usage["cacheWrite"];
		seen = true;
	}
	return seen ? { input, output, cacheRead, cacheWrite } : undefined;
}

/** Cached-read tokens as a percentage of all input-side tokens. */
export function cacheHitPercent(totals: SessionTotals | undefined): number | undefined {
	if (totals === undefined) return undefined;
	const inputSide = totals.input + totals.cacheRead + totals.cacheWrite;
	if (inputSide <= 0) return undefined;
	return (totals.cacheRead / inputSide) * 100;
}

/** Session cost counting only API-billed turns. */
export function sessionCost(
	entries: readonly unknown[],
	isOAuth: (provider: string, modelId: string) => boolean,
): number | undefined {
	let cost = 0;
	let seen = false;
	for (const entry of entries) {
		const message = assistantUsageMessage(entry);
		if (message === undefined) continue;
		seen = true;
		const provider = message.record["provider"];
		const model = message.record["model"];
		if (typeof provider === "string" && typeof model === "string" && isOAuth(provider, model)) {
			continue;
		}
		const usageCost = message.usage["cost"];
		if (typeof usageCost === "object" && usageCost !== null) {
			const total = (usageCost as Record<string, unknown>)["total"];
			if (typeof total === "number") cost += total;
		}
	}
	return seen ? cost : undefined;
}
