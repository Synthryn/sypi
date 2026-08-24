import { describe, expect, it } from "vitest";

import {
  AgentStreamController,
  ApprovalQueueController,
  type AgentStreamEntry,
  type ApprovalRequest,
  type ApprovalQueueOptions,
} from "../src/index.ts";

const approval: ApprovalRequest = {
  id: "tool-1",
  title: "run tests",
  description: "execute the project test command",
  risk: "medium",
  tool: "shell",
};

describe("agent workflow controllers", () => {
  it("serializes approval decisions and rejects duplicate requests", () => {
    const controller = new ApprovalQueueController();
    expect(controller.enqueue(approval)).toMatchObject({ ok: true });
    expect(controller.enqueue(approval)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    const token = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.approve("tool-1", token)).toMatchObject({ ok: true });
    expect(controller.snapshot.pending).toEqual([]);
    expect(controller.snapshot.history).toMatchObject([{ id: "tool-1", decision: "approved" }]);
    expect(controller.reject("tool-1", token)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("routes command decisions through the same queue mutation", () => {
    const controller = new ApprovalQueueController({ pending: [approval] });
    const token = controller.snapshot.pending[0]?.instanceToken;
    const result = controller.dispatch({
      kind: "command",
      commandId: "approval.reject",
      text: "tool-1",
      instanceToken: token,
    });
    expect(result).toMatchObject({ ok: true, value: { activated: true } });
    expect(controller.snapshot.history[0]).toMatchObject({ decision: "rejected" });
  });

  it("rejects a stale decision after an ID is reused", () => {
    const controller = new ApprovalQueueController({ pending: [approval] });
    const firstToken = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.approve("tool-1", firstToken)).toMatchObject({ ok: true });
    expect(
      controller.enqueue({ ...approval, title: "delete production data", risk: "critical" }),
    ).toMatchObject({ ok: true });
    const replacementToken = controller.snapshot.pending[0]?.instanceToken;
    expect(replacementToken).not.toBe(firstToken);
    expect(controller.approve("tool-1", firstToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.approve("tool-1", replacementToken)).toMatchObject({ ok: true });
  });

  it("does not reuse an instance token when a pending request is reconstructed", () => {
    let tokenNumber = 0;
    const tokenFactory = () => `test-token-${String(++tokenNumber)}`;
    const first = new ApprovalQueueController({
      pending: [approval],
      instanceTokenFactory: tokenFactory,
    });
    const oldToken = first.snapshot.pending[0]?.instanceToken;
    const restarted = new ApprovalQueueController({
      pending: [approval],
      instanceTokenFactory: tokenFactory,
    });
    const newToken = restarted.snapshot.pending[0]?.instanceToken;
    expect(newToken).not.toBe(oldToken);
    expect(restarted.approve(approval.id, oldToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(restarted.approve(approval.id, newToken)).toMatchObject({ ok: true });
  });

  it("keeps generated tokens bounded for maximum-length request IDs", () => {
    const id = "x".repeat(256);
    const controller = new ApprovalQueueController({
      pending: [{ ...approval, id }],
      instanceTokenFactory: () => "bounded-token",
    });
    const token = controller.snapshot.pending[0]?.instanceToken;
    expect(token?.length).toBeLessThanOrEqual(256);
    expect(controller.approve(id, token)).toMatchObject({ ok: true });
  });

  it("rejects pending input beyond the admitted bound instead of dropping requests", () => {
    expect(
      () =>
        new ApprovalQueueController({
          maxPending: 1,
          pending: [approval, { ...approval, id: "tool-2", title: "write a file" }],
        }),
    ).toThrow(/at most 1 pending requests/);
  });

  it("rejects replayed approval tokens shared by history and pending state", () => {
    expect(
      () =>
        new ApprovalQueueController({
          history: [
            {
              ...approval,
              instanceToken: "replayed",
              decision: "approved",
              revision: 1n,
            },
          ],
          pending: [{ ...approval, instanceToken: "replayed" }],
        }),
    ).toThrow(/instance tokens must be unique/);
  });

  it("does not synthesize a historical token that can authorize a new request", () => {
    const generatedTokens = ["x", "fresh"];
    const controller = new ApprovalQueueController({
      history: [
        { ...approval, instanceToken: "approval-0-x", decision: "approved", revision: 1n },
        { ...approval, id: "other", instanceToken: "x", decision: "approved", revision: 2n },
      ],
      instanceTokenFactory: () => String(generatedTokens.shift()),
    });
    expect(controller.enqueue({ ...approval, id: "same" })).toMatchObject({ ok: true });
    const token = controller.snapshot.pending[0]?.instanceToken;
    expect(token).not.toBe("approval-0-x");
    expect(token).not.toBe("x");
  });

  it("keeps generated approval tokens unique after history eviction", () => {
    const controller = new ApprovalQueueController({
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(controller.enqueue(approval)).toMatchObject({ ok: true });
    const firstToken = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.approve(approval.id, firstToken)).toMatchObject({ ok: true });
    expect(controller.enqueue(approval)).toMatchObject({ ok: true });
    const secondToken = controller.snapshot.pending[0]?.instanceToken;
    expect(secondToken).not.toBe(firstToken);
    expect(controller.reject(approval.id, secondToken)).toMatchObject({ ok: true });
    expect(controller.snapshot.history).toHaveLength(1);
    expect(controller.enqueue(approval)).toMatchObject({ ok: true });
    const replacementToken = controller.snapshot.pending[0]?.instanceToken;
    expect(replacementToken).not.toBe(firstToken);
    expect(controller.approve(approval.id, firstToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.approve(approval.id, replacementToken)).toMatchObject({ ok: true });
  });

  it("rejects malformed persisted approval tokens", () => {
    const malformed = {
      ...approval,
      instanceToken: "\u0000replayed",
      decision: "approved" as const,
      revision: 1n,
    };
    expect(() => new ApprovalQueueController({ history: [malformed] })).toThrow(/invalid record/);
  });

  it("mints a new token when a stale request is reconstructed after eviction", () => {
    const first = new ApprovalQueueController({
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(first.enqueue(approval)).toMatchObject({ ok: true });
    const firstToken = first.snapshot.pending[0]?.instanceToken;
    expect(first.approve(approval.id, firstToken)).toMatchObject({ ok: true });
    expect(first.enqueue(approval)).toMatchObject({ ok: true });
    const secondToken = first.snapshot.pending[0]?.instanceToken;
    expect(first.reject(approval.id, secondToken)).toMatchObject({ ok: true });

    const restarted = new ApprovalQueueController({
      history: first.snapshot.history,
      pending: [{ ...approval, instanceToken: firstToken }],
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    const restoredToken = restarted.snapshot.pending[0]?.instanceToken;
    expect(restoredToken).not.toBe(firstToken);
    expect(restarted.approve(approval.id, firstToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(restarted.approve(approval.id, restoredToken)).toMatchObject({ ok: true });
  });

  it("does not accept an evicted token as the next request identity", () => {
    const controller = new ApprovalQueueController({
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(controller.enqueue(approval)).toMatchObject({ ok: true });
    const firstToken = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.approve(approval.id, firstToken)).toMatchObject({ ok: true });
    expect(controller.enqueue(approval)).toMatchObject({ ok: true });
    const secondToken = controller.snapshot.pending[0]?.instanceToken;
    expect(controller.reject(approval.id, secondToken)).toMatchObject({ ok: true });
    expect(controller.enqueue({ ...approval, instanceToken: firstToken })).toMatchObject({
      ok: true,
    });
    const replacementToken = controller.snapshot.pending[0]?.instanceToken;
    expect(replacementToken).not.toBe(firstToken);
    expect(controller.approve(approval.id, firstToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.approve(approval.id, replacementToken)).toMatchObject({ ok: true });
  });

  it("checks duplicate tokens before trimming persisted history", () => {
    const history = [
      {
        ...approval,
        instanceToken: "duplicate",
        decision: "approved" as const,
        revision: 1n,
      },
      {
        ...approval,
        id: "other",
        instanceToken: "duplicate",
        decision: "rejected" as const,
        revision: 2n,
      },
    ] as const;
    expect(() => new ApprovalQueueController({ maxHistory: 1, history })).toThrow(
      /instance tokens must be unique/,
    );
  });

  it("rejects an evicted token when rehydration enqueues it after restart", () => {
    const live = new ApprovalQueueController({
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(live.enqueue(approval)).toMatchObject({ ok: true });
    const evictedToken = live.snapshot.pending[0]?.instanceToken;
    expect(live.approve(approval.id, evictedToken)).toMatchObject({ ok: true });
    expect(live.enqueue(approval)).toMatchObject({ ok: true });
    const retainedToken = live.snapshot.pending[0]?.instanceToken;
    expect(live.reject(approval.id, retainedToken)).toMatchObject({ ok: true });

    const restarted = new ApprovalQueueController({
      history: live.snapshot.history,
      maxHistory: 1,
      instanceTokenFactory: () => "repeated",
    });
    expect(restarted.enqueue({ ...approval, instanceToken: evictedToken })).toMatchObject({
      ok: true,
    });
    const replacementToken = restarted.snapshot.pending[0]?.instanceToken;
    expect(replacementToken).not.toBe(evictedToken);
    expect(restarted.approve(approval.id, evictedToken)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(restarted.approve(approval.id, replacementToken)).toMatchObject({ ok: true });
  });

  it("rejects non-array persisted approval containers", () => {
    const options: ApprovalQueueOptions = {};
    Reflect.set(options, "history", { malformed: true });
    expect(() => new ApprovalQueueController(options)).toThrow("approval history must be an array");
  });

  it("rejects malformed optional request fields at the controller boundary", () => {
    const malformedDescription = Object.assign({}, approval);
    Reflect.set(malformedDescription, "description", 5);
    expect(
      () =>
        new ApprovalQueueController({
          pending: [malformedDescription],
        }),
    ).toThrow(/malformed request/);
    const controller = new ApprovalQueueController();
    const malformedTool = Object.assign({}, approval);
    Reflect.set(malformedTool, "tool", []);
    expect(controller.enqueue(malformedTool)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("keeps stream entries keyed, bounded, and lifecycle-safe", () => {
    const controller = new AgentStreamController({ maxEntries: 2, maxBytes: 256 });
    expect(
      controller.append({ id: "a", kind: "assistant", status: "running", content: "hello" }),
    ).toMatchObject({ ok: true });
    expect(controller.update("a", { content: "hello world" })).toMatchObject({ ok: true });
    expect(controller.complete("a")).toMatchObject({ ok: true });
    expect(
      controller.append({ id: "b", kind: "tool", status: "completed", content: "result" }),
    ).toMatchObject({ ok: true });
    expect(
      controller.append({ id: "c", kind: "assistant", status: "queued", content: "next" }),
    ).toMatchObject({ ok: true });
    expect(controller.snapshot.entries).toHaveLength(2);
    expect(controller.snapshot.entries.map((entry) => entry.id)).toEqual(["b", "c"]);
    expect(controller.snapshot.trimmed).toBe(1);
    expect(controller.cancel("missing")).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("never admits an entry larger than the byte bound", () => {
    const controller = new AgentStreamController({ maxBytes: 1 });
    expect(
      controller.append({ id: "wide", kind: "assistant", status: "running", content: "hello" }),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(controller.snapshot.bytes).toBeLessThanOrEqual(1);
    expect(controller.snapshot.entries).toEqual([]);
  });

  it("evicts older rows when an active stream entry grows", () => {
    const controller = new AgentStreamController({ maxEntries: 4, maxBytes: 30 });
    expect(
      controller.append({ id: "old", kind: "tool", status: "completed", content: "old" }),
    ).toMatchObject({ ok: true });
    expect(
      controller.append({ id: "live", kind: "assistant", status: "running", content: "a" }),
    ).toMatchObject({ ok: true });
    expect(controller.update("live", { content: "a growing response" })).toMatchObject({
      ok: true,
    });
    expect(controller.snapshot.entries.at(-1)).toMatchObject({
      id: "live",
      content: "a growing response",
      status: "running",
    });
    expect(controller.snapshot.bytes).toBeLessThanOrEqual(30);
    expect(controller.snapshot.entries.some((entry) => entry.id === "old")).toBe(false);
  });

  it("rejects stale lifecycle updates after completion", () => {
    const controller = new AgentStreamController();
    expect(
      controller.append({ id: "live", kind: "assistant", status: "running", content: "a" }),
    ).toMatchObject({ ok: true });
    expect(controller.complete("live")).toMatchObject({ ok: true });
    expect(controller.update("live", { status: "running", content: "stale" })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("keeps high-volume stream appends bounded while retaining immutable checkpoints", () => {
    const controller = new AgentStreamController({ maxEntries: 16_384 });
    const checkpoints: Array<readonly AgentStreamEntry[]> = [];
    const started = performance.now();
    for (let index = 0; index < 1; index += 1) {
      expect(
        controller.append({
          id: `entry-${String(index)}`,
          kind: "assistant",
          status: "completed",
          content: "x",
        }),
      ).toMatchObject({ ok: true });
    }
    checkpoints.push(controller.snapshot.entries);
    for (let index = 1; index < 8_192; index += 1) {
      expect(
        controller.append({
          id: `entry-${String(index)}`,
          kind: "assistant",
          status: "completed",
          content: "x",
        }),
      ).toMatchObject({ ok: true });
    }
    checkpoints.push(controller.snapshot.entries);
    for (let index = 8_192; index < 16_384; index += 1) {
      expect(
        controller.append({
          id: `entry-${String(index)}`,
          kind: "assistant",
          status: "completed",
          content: "x",
        }),
      ).toMatchObject({ ok: true });
    }
    checkpoints.push(controller.snapshot.entries);
    for (let index = 16_384; index < 32_000; index += 1) {
      expect(
        controller.append({
          id: `entry-${String(index)}`,
          kind: "assistant",
          status: "completed",
          content: "x",
        }),
      ).toMatchObject({ ok: true });
    }
    checkpoints.push(controller.snapshot.entries);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(8_000);
    expect(controller.snapshot.entries).toHaveLength(16_384);
    expect(controller.snapshot.entries[0]?.id).toBe("entry-15616");
    expect(controller.snapshot.entries.at(-1)?.id).toBe("entry-31999");
    expect(controller.snapshot.trimmed).toBe(15_616);
    expect(checkpoints[0]).toHaveLength(1);
    expect(checkpoints[0]?.[0]?.id).toBe("entry-0");
    expect(checkpoints[1]).toHaveLength(8_192);
    expect(checkpoints[1]?.[0]?.id).toBe("entry-0");
    expect(checkpoints[2]).toHaveLength(16_384);
    expect(checkpoints[2]?.[0]?.id).toBe("entry-0");
    expect(checkpoints[3]).toHaveLength(16_384);
    expect(checkpoints[3]?.[0]?.id).toBe("entry-15616");
  });

  it("updates keyed rows without rebuilding the retained stream", () => {
    const controller = new AgentStreamController({ maxEntries: 12_000 });
    for (let index = 0; index < 12_000; index += 1) {
      expect(
        controller.append({
          id: `row-${String(index)}`,
          kind: "tool",
          status: "completed",
          content: "result",
        }),
      ).toMatchObject({ ok: true });
    }
    const checkpoint = controller.snapshot.entries;
    const started = performance.now();
    for (let index = 0; index < 1_000; index += 1) {
      expect(controller.update(`row-${String(index * 11)}`, { title: "indexed" })).toMatchObject({
        ok: true,
      });
    }
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(controller.snapshot.entries).toHaveLength(12_000);
    expect(controller.snapshot.entries[0]).toMatchObject({ id: "row-0", title: "indexed" });
    expect(checkpoint[0]).toMatchObject({ id: "row-0" });
    expect(checkpoint[0]?.title).toBeUndefined();
    expect(checkpoint[11]?.title).toBeUndefined();
  });
});
