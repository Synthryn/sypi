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
	/**
	 * Decide one complete context-append offer. Results retain input order so an
	 * admission host can rank competing sources without extension load order
	 * becoming policy.
	 */
	reserveAll?(
		candidates: readonly ContextAppendCandidate[],
	): readonly ContextAppendReserveResult[] | Promise<readonly ContextAppendReserveResult[]>;
	commit(candidate: ContextAppendCandidate): void | Promise<void>;
	/** Undo a successful reservation that did not reach provider-bound context. */
	release?(candidate: ContextAppendCandidate): void | Promise<void>;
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
		const [offered] = await this.offerAll([candidate]);
		if (offered === undefined) throw new Error("context append offer result is missing");
		return offered;
	}

	async offerAll(candidates: readonly ContextAppendCandidate[]): Promise<readonly ContextAppendOfferResult[]> {
		const snapshots = candidates.map(snapshot);
		const ids = new Set<string>();
		for (const candidate of snapshots) {
			if (ids.has(candidate.id)) throw new Error(`context append candidate id is duplicated: ${candidate.id}`);
			ids.add(candidate.id);
		}
		const frozenSnapshots = Object.freeze(snapshots);
		const decisions: readonly ContextAppendReserveResult[] = this.admission?.reserveAll
			? await this.admission.reserveAll(frozenSnapshots)
			: await Promise.all(
				frozenSnapshots.map((candidate) => this.admission?.reserve(candidate) ?? ({ reserved: true } as const)),
			);
		if (decisions.length !== frozenSnapshots.length) {
			throw new Error("context append admission result count does not match offered candidates");
		}
		return Object.freeze(decisions.map((decision, index) => {
			if (!decision.reserved) return Object.freeze({ reserved: false, reason: decision.reason });
			const candidate = frozenSnapshots[index];
			if (candidate === undefined) throw new Error("context append candidate is missing");
			const reservation = Object.freeze({ candidate });
			this.reservations.add(reservation);
			return Object.freeze({ reserved: true, reservation });
		}));
	}

	async commit(reservation: ContextAppendReservation): Promise<void> {
		if (!this.reservations.has(reservation)) {
			throw new Error("context append reservation is unknown or already committed");
		}
		await this.admission?.commit(reservation.candidate);
		this.reservations.delete(reservation);
	}

	async discard(reservation: ContextAppendReservation): Promise<void> {
		if (!this.reservations.has(reservation)) {
			throw new Error("context append reservation is unknown or already settled");
		}
		await this.admission?.release?.(reservation.candidate);
		this.reservations.delete(reservation);
	}
}
