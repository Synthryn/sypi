import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { describe, expect, it } from "vitest";
import { PromptCacheAuditService } from "../src/core/prompt-cache-audit.ts";
import { sanitizeToolPairs } from "../src/core/tool-pairs.ts";

function audit(service: PromptCacheAuditService, messages: readonly AgentMessage[]) {
	return service.audit({ systemPrompt: "stable system prompt", tools: [], messages });
}

describe("prompt cache audit", () => {
	it("audits final transformed prefix, never live tail", () => {
		const service = new PromptCacheAuditService();
		const transformed = sanitizeToolPairs([
			{ role: "toolResult", toolCallId: "orphan", toolName: "read", content: [{ type: "text", text: "2026-08-01" }] },
			{ role: "user", content: [{ type: "text", text: "live 2026-08-01" }] },
		]);

		const result = audit(service, transformed);
		expect(result.summary).toMatchObject({ findings: 0, high: 0, turn: 1 });

		const finalMessages: AgentMessage[] = [
			{ role: "user", content: [{ type: "text", text: "cached 2026-08-01" }] },
			{ role: "user", content: [{ type: "text", text: "live turn" }] },
		];
		expect(audit(service, finalMessages).summary).toMatchObject({ high: 1, worst: "high", turn: 2 });
	});

	it("notifies once and cannot regress its last published summary", () => {
		const service = new PromptCacheAuditService();
		const olderTurn = service.beginTurn();
		const newerTurn = service.beginTurn();
		const newer = service.audit(
			{ systemPrompt: "stable", tools: [], messages: [{ role: "user", content: [{ type: "text", text: "live" }] }] },
			newerTurn,
		);
		const stale = service.audit(
			{ systemPrompt: "2026-08-01", tools: [], messages: [{ role: "user", content: [{ type: "text", text: "live" }] }] },
			olderTurn,
		);
		expect(stale.published).toBe(false);
		expect(service.getLastSummary()).toEqual(newer.summary);

		const risky = audit(service, [
			{ role: "user", content: [{ type: "text", text: "2026-08-01" }] },
			{ role: "user", content: [{ type: "text", text: "live" }] },
		]);
		expect(risky.notify).toBe(true);
		expect(JSON.stringify(risky.summary)).not.toContain("2026-08-01");

		const clean = audit(service, [{ role: "user", content: [{ type: "text", text: "live" }] }]);
		expect(clean.notify).toBe(false);
		expect(service.publish(risky.summary)).toBeUndefined();
		expect(service.getLastSummary()).toEqual(clean.summary);
	});
});
