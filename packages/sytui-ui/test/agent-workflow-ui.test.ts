import { describe, expect, it } from "vitest";
import {
  AgentStreamController,
  ApprovalQueueController,
  StructuredToolPartController,
  structuredToolPartActions,
  type AgentStreamEntry,
} from "@sytui/controllers";
import type { UIElement } from "@sytui/jsx";

import { AgentStream, ApprovalQueue, StructuredToolParts } from "../src/index.ts";

function textOf(element: UIElement): string {
  const own = element.props.text;
  const text = typeof own === "string" ? own : "";
  return text + element.children.map(textOf).join("");
}

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

describe("agent workflow catalogue", () => {
  it("renders bounded approval actions with stable per-request rows", () => {
    const controller = new ApprovalQueueController({
      pending: [
        { id: "shell-1", title: "run tests", risk: "medium", tool: "shell" },
        { id: "file-1", title: "write file", risk: "high", tool: "filesystem" },
      ],
    });
    const view = ApprovalQueue({ id: "approvals", controller });
    expect(view.children).toHaveLength(2);
    expect(view.props.semantics).toMatchObject({ value: "2 pending approvals" });
    expect(view.children[0]?.children).toHaveLength(4);
  });

  it("keeps Tab available for focus traversal instead of deferring an approval", () => {
    const view = ApprovalQueue({
      id: "approvals",
      requests: [{ id: "shell-1", title: "run tests", risk: "medium" }],
    });
    const serialized = JSON.stringify(view);
    expect(serialized).toContain('"d"');
    expect(serialized).not.toContain('"Tab"');
    expect(serialized).toContain('"r"');
    expect(serialized).not.toContain('"Escape"');
  });

  it("makes hidden pending approvals explicit", () => {
    const view = ApprovalQueue({
      id: "approvals",
      maxVisible: 1,
      requests: [
        { id: "shell-1", title: "run tests" },
        { id: "file-1", title: "write file" },
      ],
    });
    expect(JSON.stringify(view)).toContain("+1 more approvals");
  });

  it("maps stream lifecycle rows into the existing bounded transcript surface", () => {
    const controller = new AgentStreamController();
    expect(
      controller.append({
        id: "assistant-1",
        kind: "assistant",
        status: "running",
        content: "hello",
      }),
    ).toMatchObject({ ok: true });
    const view = AgentStream({ id: "stream", controller });
    expect(view.props.semantics).toMatchObject({ role: "log", name: "agent stream" });
    expect(view.children).toHaveLength(1);
    expect(JSON.stringify(view)).toContain("running");
  });

  it("maps only the requested tail window from a large direct stream", () => {
    let contentReads = 0;
    const entries: AgentStreamEntry[] = Array.from({ length: 65_536 }, (_, index) => ({
      id: `entry-${String(index)}`,
      kind: "assistant",
      status: "completed",
      get content() {
        contentReads += 1;
        return `entry ${String(index)}`;
      },
    }));

    const view = AgentStream({ entries, maxMaterialized: 8 });

    expect(view.children).toHaveLength(8);
    expect(contentReads).toBeLessThanOrEqual(16);
    expect(textOf(view)).toContain("entry 65535");
    expect(textOf(view)).not.toContain("entry 0");
    expect(view.props.semantics).toMatchObject({
      value: "65536 entries",
      description: "following tail; older entries omitted",
    });
  });

  it("renders only the hot tail of a 65k-entry indexed stream", () => {
    const controller = new AgentStreamController();
    expect(
      controller.appendMany(
        Array.from({ length: 65_536 }, (_, index) => ({
          id: `entry-${String(index)}`,
          kind: "assistant" as const,
          status: "completed" as const,
          content: `entry ${String(index)}`,
        })),
      ),
    ).toMatchObject({ ok: true });

    const view = AgentStream({ controller, maxMaterialized: 8 });

    expect(view.children).toHaveLength(8);
    expect(textOf(view)).toContain("entry 65535");
    expect(textOf(view)).not.toContain("entry 0");
  });

  it("retains offset selection while keeping loading and error states bounded", () => {
    const entries: readonly AgentStreamEntry[] = Array.from({ length: 10 }, (_, index) => ({
      id: `entry-${String(index)}`,
      kind: "tool",
      status: "completed",
      content: `entry ${String(index)}`,
    }));
    const selected = AgentStream({
      entries,
      maxMaterialized: 3,
      followTail: false,
      offset: 2,
    });
    expect(textOf(selected)).toContain("entry 2");
    expect(textOf(selected)).not.toContain("entry 9");

    const loading = AgentStream({
      entries,
      status: "loading",
      loadingLabel: "waiting for agent",
    });
    expect(textOf(loading)).toContain("waiting for agent");

    const error = AgentStream({ entries, status: "error", message: "stream disconnected" });
    expect(textOf(error)).toContain("stream disconnected");
  });

  it("projects structured tool parts through the AgentStream surface without changing its default", () => {
    const controller = new StructuredToolPartController({
      parts: [
        {
          id: "part-1",
          messageId: "message-1",
          callId: "call-1",
          kind: "progress",
          status: "running",
          progress: 0.5,
          detail: "checking files",
        },
        {
          id: "part-2",
          messageId: "message-1",
          callId: "call-1",
          kind: "error",
          status: "failed",
          error: "command failed",
        },
      ],
    });
    const view = AgentStream({ id: "stream", partController: controller, maxMaterialized: 2 });
    expect(textOf(view)).toContain("progress: 50%");
    expect(textOf(view)).toContain("error: command failed");
    expect(JSON.stringify(view)).toContain("tool-part.retry");
    expect(view.props.semantics).toMatchObject({ role: "log", value: "2 tool parts" });
  });

  it("replaces rendered retry and cancel identities after a failed attempt", () => {
    const controller = new StructuredToolPartController({
      parts: [
        {
          id: "retry-part",
          messageId: "message-1",
          callId: "call-1",
          kind: "output",
          status: "running",
          output: "working",
        },
      ],
    });
    const initialPart = required(controller.partById("retry-part"), "missing initial part");
    const initialAction = required(
      structuredToolPartActions(initialPart)[0],
      "missing initial action",
    );
    expect(JSON.stringify(StructuredToolParts({ controller }))).toContain(initialAction.id);

    expect(controller.fail("retry-part", "failed")).toMatchObject({ ok: true });
    expect(controller.retry("retry-part")).toMatchObject({ ok: true });
    const retriedPart = required(controller.partById("retry-part"), "missing retried part");
    const retriedAction = required(
      structuredToolPartActions(retriedPart)[0],
      "missing retried action",
    );
    const retriedView = JSON.stringify(StructuredToolParts({ controller }));
    expect(retriedAction.id).not.toBe(initialAction.id);
    expect(retriedView).not.toContain(initialAction.id);
    expect(retriedView).toContain(retriedAction.id);
  });

  it("lazily projects only the visible AgentStream entry window", () => {
    let contentReads = 0;
    const entries: AgentStreamEntry[] = Array.from({ length: 65_536 }, (_, index) => ({
      id: `entry-${String(index)}`,
      kind: "tool",
      status: "completed",
      get content() {
        contentReads += 1;
        return `result ${String(index)}`;
      },
    }));
    const view = StructuredToolParts({ entries, maxMaterialized: 4 });
    expect(view.children).toHaveLength(4);
    expect(contentReads).toBeLessThanOrEqual(8);
    expect(textOf(view)).toContain("result 65535");
    expect(textOf(view)).not.toContain("result 0");
  });
});
