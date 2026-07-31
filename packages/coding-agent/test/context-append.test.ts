import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { describe, expect, it, vi } from "vitest";
import {
	type ContextAppendAdmission,
	type ContextAppendCandidate,
	ContextAppendCoordinator,
	type ContextAppendReservation,
} from "../src/core/context-append.ts";

function candidate(content: AgentMessage): ContextAppendCandidate {
	return {
		id: "memory:project-summary",
		source: "memory",
		kind: "memory",
		content,
		required: false,
		value: 10,
		worstCaseTokens: 24,
	};
}

describe("ContextAppendCoordinator", () => {
	it("reserves and commits one frozen candidate snapshot", async () => {
		const reserve = vi.fn<ContextAppendAdmission["reserve"]>(() => ({ reserved: true }));
		const commit = vi.fn<ContextAppendAdmission["commit"]>();
		const coordinator = new ContextAppendCoordinator({ reserve, commit });
		const message: AgentMessage = { role: "user", content: "original", timestamp: 1 };

		const offered = await coordinator.offer(candidate(message));
		expect(offered.reserved).toBe(true);
		if (!offered.reserved) throw new Error("expected context append reservation");

		message.content = "changed";
		expect(offered.reservation.candidate.content).toMatchObject({ content: "original" });
		expect(Object.isFrozen(offered.reservation.candidate)).toBe(true);
		expect(Object.isFrozen(offered.reservation.candidate.content)).toBe(true);

		await coordinator.commit(offered.reservation);
		expect(commit).toHaveBeenCalledWith(offered.reservation.candidate);
		await expect(coordinator.commit(offered.reservation)).rejects.toThrow(
			"context append reservation is unknown or already committed",
		);
	});

	it("returns refusal without creating a committable reservation", async () => {
		const reserve = vi.fn<ContextAppendAdmission["reserve"]>(() => ({
			reserved: false,
			reason: "conversation budget exhausted",
		}));
		const commit = vi.fn<ContextAppendAdmission["commit"]>();
		const coordinator = new ContextAppendCoordinator({ reserve, commit });
		const append = candidate({ role: "user", content: "blocked", timestamp: 1 });

		expect(await coordinator.offer(append)).toEqual({
			reserved: false,
			reason: "conversation budget exhausted",
		});
		const forged: ContextAppendReservation = { candidate: append };
		await expect(coordinator.commit(forged)).rejects.toThrow(
			"context append reservation is unknown or already committed",
		);
		expect(commit).not.toHaveBeenCalled();
	});

	it("defaults to reserve when no admission owner is installed", async () => {
		const coordinator = new ContextAppendCoordinator();
		const offered = await coordinator.offer(candidate({ role: "user", content: "core context", timestamp: 1 }));

		expect(offered.reserved).toBe(true);
		if (!offered.reserved) throw new Error("expected context append reservation");
		await expect(coordinator.commit(offered.reservation)).resolves.toBeUndefined();
	});
});
