import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";

/** Default bounded space for optional context additions, independent of the provider message ledger. */
export const DEFAULT_CONTEXT_APPEND_TOKENS = 4_096;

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
  /**
   * Reconcile resident additions with the next provider-bound context before
   * accepting its offers. The ids are the complete live optional append set.
   */
  reconcile?(candidateIds: readonly string[]): void | Promise<void>;
  reserve(
    candidate: ContextAppendCandidate,
  ): ContextAppendReserveResult | Promise<ContextAppendReserveResult>;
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

export interface ContextAppendBudgetOptions {
  /** Maximum worst-case tokens available to committed context additions. */
  readonly limitTokens: number;
  /** Tokens held back for provider output before additions may be admitted. */
  readonly reserveOutputTokens: number;
}

/**
 * Resolve the optional-append allocation from the trusted effective profile.
 * This budget covers only metadata-bearing additions; provider-message
 * accounting remains with the request budget policy.
 */
export function createProfileContextAppendAdmission(
  options: EffectiveProfileOptions,
): ContextAppendAdmission {
  const configured = readProfileBlock(options, "budget")?.["appendTokens"];
  const limitTokens =
    typeof configured === "number" && Number.isSafeInteger(configured) && configured >= 0
      ? configured
      : DEFAULT_CONTEXT_APPEND_TOKENS;
  return new ContextAppendBudget({ limitTokens, reserveOutputTokens: 0 });
}

interface ReservedAppend {
  readonly candidate: ContextAppendCandidate;
  readonly replacedTokens: number;
}

function compareCandidateValue(
  left: ContextAppendCandidate,
  right: ContextAppendCandidate,
): number {
  const leftDensity =
    left.worstCaseTokens === 0 ? Number.POSITIVE_INFINITY : left.value / left.worstCaseTokens;
  const rightDensity =
    right.worstCaseTokens === 0 ? Number.POSITIVE_INFINITY : right.value / right.worstCaseTokens;
  if (leftDensity !== rightDensity) return rightDensity - leftDensity;
  if (left.value !== right.value) return right.value - left.value;
  return left.id.localeCompare(right.id);
}

function validateCandidate(candidate: ContextAppendCandidate): void {
  if (candidate.id.trim() === "") throw new Error("context append candidate id must not be empty");
  if (candidate.source.trim() === "")
    throw new Error("context append candidate source must not be empty");
  if (!Number.isFinite(candidate.value) || candidate.value < 0) {
    throw new Error("context append candidate value must be a finite non-negative number");
  }
  if (!Number.isSafeInteger(candidate.worstCaseTokens) || candidate.worstCaseTokens < 0) {
    throw new Error("context append candidate worstCaseTokens must be a non-negative safe integer");
  }
}

/**
 * Host-owned cumulative admission policy for metadata-bearing additions.
 * Reservations are separate from committed residency so discarded appends do
 * not consume a future request's budget.
 */
export class ContextAppendBudget implements ContextAppendAdmission {
  private readonly capacity: number;
  private readonly committed = new Map<string, ContextAppendCandidate>();
  private readonly reserved = new Map<string, ReservedAppend>();

  constructor(options: ContextAppendBudgetOptions) {
    if (!Number.isSafeInteger(options.limitTokens) || options.limitTokens < 0) {
      throw new Error("context append budget limitTokens must be a non-negative safe integer");
    }
    if (!Number.isSafeInteger(options.reserveOutputTokens) || options.reserveOutputTokens < 0) {
      throw new Error(
        "context append budget reserveOutputTokens must be a non-negative safe integer",
      );
    }
    this.capacity = Math.max(options.limitTokens - options.reserveOutputTokens, 0);
  }

  committedTokens(): number {
    return [...this.committed.values()].reduce(
      (total, candidate) => total + candidate.worstCaseTokens,
      0,
    );
  }

  async reconcile(candidateIds: readonly string[]): Promise<void> {
    const liveIds = new Set(candidateIds);
    for (const [id, candidate] of this.committed) {
      if (!liveIds.has(id)) await this.evict(candidate);
    }
  }

  async reserve(candidate: ContextAppendCandidate): Promise<ContextAppendReserveResult> {
    const [decision] = await this.reserveAll([candidate]);
    if (decision === undefined) throw new Error("context append budget decision is missing");
    return decision;
  }

  async reserveAll(
    candidates: readonly ContextAppendCandidate[],
  ): Promise<readonly ContextAppendReserveResult[]> {
    const offeredIds = new Set<string>();
    for (const candidate of candidates) {
      validateCandidate(candidate);
      if (offeredIds.has(candidate.id)) {
        throw new Error(`context append budget candidate id is duplicated: ${candidate.id}`);
      }
      offeredIds.add(candidate.id);
      if (this.reserved.has(candidate.id)) {
        throw new Error(`context append budget candidate is already reserved: ${candidate.id}`);
      }
    }

    let available = this.capacity - this.committedTokens() - this.reservedTokens();
    const decisions = new Map<string, ContextAppendReserveResult>();
    const required = candidates.filter((candidate) => candidate.required);
    const optional = candidates
      .filter((candidate) => !candidate.required)
      .toSorted(compareCandidateValue);
    for (const candidate of [...required, ...optional]) {
      const existing = this.committed.get(candidate.id);
      const replacedTokens = existing?.worstCaseTokens ?? 0;
      const requiredTokens = candidate.worstCaseTokens - replacedTokens;
      if (requiredTokens > available) {
        decisions.set(candidate.id, {
          reserved: false,
          reason: `context append budget has ${Math.max(available, 0)} tokens available, ${candidate.worstCaseTokens} required`,
        });
        continue;
      }
      available -= requiredTokens;
      this.reserved.set(candidate.id, { candidate, replacedTokens });
      decisions.set(candidate.id, { reserved: true });
    }
    return candidates.map((candidate) => {
      const decision = decisions.get(candidate.id);
      if (decision === undefined) throw new Error("context append budget decision is missing");
      return decision;
    });
  }

  async commit(candidate: ContextAppendCandidate): Promise<void> {
    const reserved = this.reserved.get(candidate.id);
    if (reserved === undefined || reserved.candidate !== candidate) {
      throw new Error(`context append budget candidate is not reserved: ${candidate.id}`);
    }
    this.reserved.delete(candidate.id);
    this.committed.set(candidate.id, candidate);
  }

  async release(candidate: ContextAppendCandidate): Promise<void> {
    const reserved = this.reserved.get(candidate.id);
    if (reserved === undefined || reserved.candidate !== candidate) {
      throw new Error(`context append budget candidate is not reserved: ${candidate.id}`);
    }
    this.reserved.delete(candidate.id);
  }

  /**
   * Remove context that the host has dropped, such as after compaction. Identity
   * matching prevents an old replacement from evicting the current residency.
   */
  async evict(candidate: ContextAppendCandidate): Promise<void> {
    const committed = this.committed.get(candidate.id);
    if (committed === undefined || committed !== candidate) {
      throw new Error(`context append budget candidate is not committed: ${candidate.id}`);
    }
    this.committed.delete(candidate.id);
  }

  private reservedTokens(): number {
    return [...this.reserved.values()].reduce(
      (total, reservation) =>
        total + reservation.candidate.worstCaseTokens - reservation.replacedTokens,
      0,
    );
  }
}

export interface ContextAppendReservation {
  readonly candidate: ContextAppendCandidate;
}

export type ContextAppendOfferResult =
  | { readonly reserved: true; readonly reservation: ContextAppendReservation }
  | { readonly reserved: false; readonly reason: string };

function deepFreeze<T>(value: T, seen = new WeakSet()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) deepFreeze(Reflect.get(value, key), seen);
  return Object.freeze(value);
}

function snapshot(candidate: ContextAppendCandidate): ContextAppendCandidate {
  validateCandidate(candidate);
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

  async reconcile(candidateIds: readonly string[]): Promise<void> {
    const uniqueIds = new Set<string>();
    for (const id of candidateIds) {
      if (id.trim() === "") throw new Error("context append candidate id must not be empty");
      if (uniqueIds.has(id)) throw new Error(`context append candidate id is duplicated: ${id}`);
      uniqueIds.add(id);
    }
    await this.admission?.reconcile?.(Object.freeze([...uniqueIds]));
  }

  async offerAll(
    candidates: readonly ContextAppendCandidate[],
  ): Promise<readonly ContextAppendOfferResult[]> {
    const snapshots = candidates.map(snapshot);
    const ids = new Set<string>();
    for (const candidate of snapshots) {
      if (ids.has(candidate.id))
        throw new Error(`context append candidate id is duplicated: ${candidate.id}`);
      ids.add(candidate.id);
    }
    const frozenSnapshots = Object.freeze(snapshots);
    const decisions: readonly ContextAppendReserveResult[] = this.admission?.reserveAll
      ? await this.admission.reserveAll(frozenSnapshots)
      : await Promise.all(
          frozenSnapshots.map(async (candidate) =>
            this.admission ? this.admission.reserve(candidate) : ({ reserved: true } as const),
          ),
        );
    if (decisions.length !== frozenSnapshots.length) {
      throw new Error("context append admission result count does not match offered candidates");
    }
    return Object.freeze(
      decisions.map((decision, index) => {
        if (!decision.reserved) return Object.freeze({ reserved: false, reason: decision.reason });
        const candidate = frozenSnapshots[index];
        if (candidate === undefined) throw new Error("context append candidate is missing");
        const reservation = Object.freeze({ candidate });
        this.reservations.add(reservation);
        return Object.freeze({ reserved: true, reservation });
      }),
    );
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
