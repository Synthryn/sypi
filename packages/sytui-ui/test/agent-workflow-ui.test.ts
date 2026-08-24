import { describe, expect, it } from "vitest";
import { AgentStreamController, ApprovalQueueController } from "@sytui/controllers";

import { AgentStream, ApprovalQueue } from "../src/index.ts";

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
  });
});
