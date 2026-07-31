import type { AgentMessage } from "@synthryn/sypi-agent-core";

export type ContextAppendKind = "memory" | "message" | "tool-result" | "other";

export interface ContextAppendCandidate {
	readonly id: string;
	readonly source: string;
	readonly kind: ContextAppendKind;
	readonly content: AgentMessage;
	readonly required: boolean;
	readonly value: number;
	readonly worstCaseTokens: number;
}

export type ContextAppendReserveResult =
	| { readonly reserved: true }
	| { readonly reserved: false; readonly reason: string };

export interface ContextAppendAdmission {
	reserve(candidate: ContextAppendCandidate): ContextAppendReserveResult | Promise<ContextAppendReserveResult>;
	commit(candidate: ContextAppendCandidate): void | Promise<void>;
}

export interface ContextAppendReservation {
	readonly candidate: ContextAppendCandidate;
}

export type ContextAppendOfferResult =
	| { readonly reserved: true; readonly reservation: ContextAppendReservation }
	| { readonly reserved: false; readonly reason: string };

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
	if (value === null || typeof value !== "object" || seen.has(value)) return value;
	seen.add(value);
	for (const key of Reflect.ownKeys(value)) deepFreeze(Reflect.get(value, key), seen);
	return Object.freeze(value);
}

function snapshot(candidate: ContextAppendCandidate): ContextAppendCandidate {
	if (candidate.id.trim() === "") throw new Error("context append candidate id must not be empty");
	if (candidate.source.trim() === "") throw new Error("context append candidate source must not be empty");
	if (!Number.isFinite(candidate.value) || candidate.value < 0) {
		throw new Error("context append candidate value must be a finite non-negative number");
	}
	if (!Number.isSafeInteger(candidate.worstCaseTokens) || candidate.worstCaseTokens < 0) {
		throw new Error("context append candidate worstCaseTokens must be a non-negative safe integer");
	}
	return deepFreeze(structuredClone(candidate));
}

export class ContextAppendCoordinator {
	private readonly reservations = new WeakSet<ContextAppendReservation>();
	private readonly admission: ContextAppendAdmission | undefined;

	constructor(admission?: ContextAppendAdmission) {
		this.admission = admission;
	}

	async offer(candidate: ContextAppendCandidate): Promise<ContextAppendOfferResult> {
		const candidateSnapshot = snapshot(candidate);
		const decision = (await this.admission?.reserve(candidateSnapshot)) ?? { reserved: true };
		if (!decision.reserved) return Object.freeze({ reserved: false, reason: decision.reason });

		const reservation = Object.freeze({ candidate: candidateSnapshot });
		this.reservations.add(reservation);
		return Object.freeze({ reserved: true, reservation });
	}

	async commit(reservation: ContextAppendReservation): Promise<void> {
		if (!this.reservations.delete(reservation)) {
			throw new Error("context append reservation is unknown or already committed");
		}
		await this.admission?.commit(reservation.candidate);
	}
}
