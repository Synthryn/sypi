import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { describe, expect, it, vi } from "vitest";
import {
  type ContextAppendAdmission,
  type ContextAppendCandidate,
  ContextAppendBudget,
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
    const offered = await coordinator.offer(
      candidate({ role: "user", content: "core context", timestamp: 1 }),
    );

    expect(offered.reserved).toBe(true);
    if (!offered.reserved) throw new Error("expected context append reservation");
    await expect(coordinator.commit(offered.reservation)).resolves.toBeUndefined();
  });

  it("offers all frozen candidates to a batch admission host in source order", async () => {
    const reserveAll = vi.fn<NonNullable<ContextAppendAdmission["reserveAll"]>>((appends) =>
      appends.map((append) =>
        append.value >= 5 ? { reserved: true } : { reserved: false, reason: "lower value" },
      ),
    );
    const coordinator = new ContextAppendCoordinator({
      reserve: () => ({ reserved: true }),
      reserveAll,
      commit: () => {},
    });
    const low = {
      ...candidate({ role: "user", content: "low", timestamp: 1 }),
      id: "memory:low",
      value: 1,
    };
    const high = {
      ...candidate({ role: "user", content: "high", timestamp: 2 }),
      id: "memory:high",
      value: 5,
    };

    const offered = await coordinator.offerAll([low, high]);

    expect(reserveAll).toHaveBeenCalledOnce();
    expect(reserveAll.mock.calls[0]?.[0].map((append) => append.id)).toEqual([
      "memory:low",
      "memory:high",
    ]);
    expect(Object.isFrozen(reserveAll.mock.calls[0]?.[0])).toBe(true);
    expect(offered).toMatchObject([
      { reserved: false, reason: "lower value" },
      { reserved: true, reservation: { candidate: { id: "memory:high" } } },
    ]);
  });

  it("releases a discarded reservation once", async () => {
    const release = vi.fn<NonNullable<ContextAppendAdmission["release"]>>();
    const coordinator = new ContextAppendCoordinator({
      reserve: () => ({ reserved: true }),
      commit: () => {},
      release,
    });
    const offered = await coordinator.offer(
      candidate({ role: "user", content: "discard", timestamp: 1 }),
    );
    if (!offered.reserved) throw new Error("expected context append reservation");

    await coordinator.discard(offered.reservation);
    expect(release).toHaveBeenCalledWith(offered.reservation.candidate);
    await expect(coordinator.discard(offered.reservation)).rejects.toThrow(
      "context append reservation is unknown or already settled",
    );
  });
});

describe("ContextAppendBudget", () => {
  it("ranks optional candidates by value density while retaining offered order", async () => {
    const budget = new ContextAppendBudget({ limitTokens: 100, reserveOutputTokens: 10 });
    const low = {
      ...candidate({ role: "user", content: "low", timestamp: 1 }),
      id: "memory:low",
      value: 1,
      worstCaseTokens: 60,
    };
    const high = {
      ...candidate({ role: "user", content: "high", timestamp: 2 }),
      id: "memory:high",
      value: 10,
      worstCaseTokens: 40,
    };

    const offered = [low, high];
    expect(await budget.reserveAll(offered)).toEqual([
      { reserved: false, reason: "context append budget has 50 tokens available, 60 required" },
      { reserved: true },
    ]);
    expect(offered.map((append) => append.id)).toEqual(["memory:low", "memory:high"]);
    await budget.commit(high);
    expect(budget.committedTokens()).toBe(40);
  });

  it("keeps reservations out of residency and restores discarded capacity", async () => {
    const budget = new ContextAppendBudget({ limitTokens: 50, reserveOutputTokens: 10 });
    const first = {
      ...candidate({ role: "user", content: "first", timestamp: 1 }),
      id: "memory:first",
      worstCaseTokens: 40,
    };
    const second = {
      ...candidate({ role: "user", content: "second", timestamp: 2 }),
      id: "memory:second",
      worstCaseTokens: 40,
    };

    expect(await budget.reserve(first)).toEqual({ reserved: true });
    expect(budget.committedTokens()).toBe(0);
    expect(await budget.reserve(second)).toEqual({
      reserved: false,
      reason: "context append budget has 0 tokens available, 40 required",
    });
    await budget.release(first);
    expect(await budget.reserve(second)).toEqual({ reserved: true });
    await budget.commit(second);
    expect(budget.committedTokens()).toBe(40);
  });

  it("releases residency absent from the next provider-bound context", async () => {
    const budget = new ContextAppendBudget({ limitTokens: 40, reserveOutputTokens: 0 });
    const stale = {
      ...candidate({ role: "user", content: "stale", timestamp: 1 }),
      id: "memory:stale",
      worstCaseTokens: 40,
    };
    const current = {
      ...candidate({ role: "user", content: "current", timestamp: 2 }),
      id: "memory:current",
      worstCaseTokens: 40,
    };

    await budget.reserve(stale);
    await budget.commit(stale);
    expect(budget.committedTokens()).toBe(40);
    await budget.reconcile([current.id]);
    expect(budget.committedTokens()).toBe(0);
    expect(await budget.reserve(current)).toEqual({ reserved: true });
  });

  it("replaces committed candidates by id without double-counting their prior residency", async () => {
    const budget = new ContextAppendBudget({ limitTokens: 50, reserveOutputTokens: 0 });
    const original = {
      ...candidate({ role: "user", content: "original", timestamp: 1 }),
      id: "memory:summary",
      worstCaseTokens: 40,
    };
    const replacement = {
      ...candidate({ role: "user", content: "replacement", timestamp: 2 }),
      id: "memory:summary",
      worstCaseTokens: 50,
    };

    await budget.reserve(original);
    await budget.commit(original);
    expect(await budget.reserve(replacement)).toEqual({ reserved: true });
    await budget.commit(replacement);
    expect(budget.committedTokens()).toBe(50);
  });

  it("evicts dropped residency without letting a stale replacement evict the current candidate", async () => {
    const budget = new ContextAppendBudget({ limitTokens: 50, reserveOutputTokens: 0 });
    const original = {
      ...candidate({ role: "user", content: "original", timestamp: 1 }),
      id: "memory:summary",
      worstCaseTokens: 40,
    };
    const replacement = {
      ...candidate({ role: "user", content: "replacement", timestamp: 2 }),
      id: "memory:summary",
      worstCaseTokens: 50,
    };

    await budget.reserve(original);
    await budget.commit(original);
    await budget.reserve(replacement);
    await budget.commit(replacement);
    await expect(budget.evict(original)).rejects.toThrow(
      "context append budget candidate is not committed: memory:summary",
    );
    expect(budget.committedTokens()).toBe(50);

    await budget.evict(replacement);
    expect(budget.committedTokens()).toBe(0);
    await expect(budget.evict(replacement)).rejects.toThrow(
      "context append budget candidate is not committed: memory:summary",
    );
  });

  it("rejects malformed direct offers before reserving capacity", async () => {
    const budget = new ContextAppendBudget({ limitTokens: 40, reserveOutputTokens: 0 });
    const invalid = {
      ...candidate({ role: "user", content: "invalid", timestamp: 1 }),
      id: "memory:invalid",
      worstCaseTokens: -1,
    };
    const valid = {
      ...candidate({ role: "user", content: "valid", timestamp: 2 }),
      id: "memory:valid",
      worstCaseTokens: 40,
    };

    await expect(budget.reserve(invalid)).rejects.toThrow(
      "context append candidate worstCaseTokens must be a non-negative safe integer",
    );
    expect(await budget.reserve(valid)).toEqual({ reserved: true });
  });
});
