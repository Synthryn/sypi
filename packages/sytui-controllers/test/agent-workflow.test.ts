import { describe, expect, it } from "vitest";

import {
  AgentStreamController,
  ApprovalQueueController,
  type ApprovalRequest,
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
});
