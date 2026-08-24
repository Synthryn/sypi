import { describe, expect, it } from "vitest";

import { ApprovalQueueController, approvalActionId, ControllerSet } from "@sytui/controllers";
import { createActionRegistry } from "@sytui/jsx";

import { ApprovalQueue } from "../src/index.ts";
import { createControllerSetActionHandler } from "../src/controller-actions.ts";
import { projectUi } from "./helpers.ts";

describe("ApprovalQueue registered actions", () => {
  it("exposes canonical IDs for each decision and resolves them through the registry", async () => {
    const controller = new ApprovalQueueController({
      pending: [
        { id: "approve", title: "approve", instanceToken: "approve-token" },
        { id: "reject", title: "reject", instanceToken: "reject-token" },
        { id: "defer", title: "defer", instanceToken: "defer-token" },
      ],
    });
    const set = new ControllerSet({ approvals: controller });
    const registry = createActionRegistry();
    const scene = projectUi(ApprovalQueue({ id: "approvals", controller }));
    const commands = [
      ["approve", "approve-token", "approval.approve", "approved", "approve"],
      ["reject", "reject-token", "approval.reject", "rejected", "reject"],
      ["defer", "defer-token", "approval.defer", "deferred", "defer"],
    ] as const;

    for (const [id, token, commandId, decision, label] of commands) {
      const rawActionId = approvalActionId({ id, title: id, instanceToken: token }, decision);
      const targetNodeId = scene.nodes
        .flatMap((candidate) =>
          candidate.bindings
            .filter((binding) => binding.commandId === commandId)
            .filter((binding) => binding.title === `${label} ${id}`)
            .map(() => candidate.id),
        )
        .join("");
      expect(targetNodeId).not.toBe("");
      const targetActionId = scene.nodes
        .flatMap((candidate) =>
          candidate.bindings
            .filter((binding) => binding.commandId === commandId)
            .filter((binding) => binding.title === `${label} ${id}`)
            .map((binding) => binding.actionId),
        )
        .join("");
      expect(targetActionId).not.toBe(rawActionId);
      expect(
        registry.register(
          commandId,
          createControllerSetActionHandler(set, { [commandId]: "approvals" }),
        ),
      ).toMatchObject({ ok: true });
      await expect(
        registry.dispatch(scene, targetNodeId, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true });
    }

    expect(controller.snapshot.pending).toHaveLength(0);
    expect(controller.snapshot.history.map((record) => record.decision)).toEqual([
      "approved",
      "rejected",
      "deferred",
    ]);
    expect(set.dispose()).toMatchObject({ ok: true });
  });
});
