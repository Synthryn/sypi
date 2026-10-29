import { createHash } from "node:crypto";
export async function customize(frame, request, instanceId) {
  const effect = async (spec) => {
    const admitted = await request("host.effect.admit", {
      instanceId,
      occurrenceId: frame.params.occurrenceId,
      remainingMs: 10000,
      effect: spec,
    });
    const params = {
      instanceId,
      occurrenceId: frame.params.occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: 10000,
    };
    const result = await request("host.effect.execute", params);
    return {
      result,
      replay: await request("host.effect.execute", params).catch((error) => ({
        refused: error.message,
      })),
    };
  };
  const input = frame.params.input;
  if (frame.params.handler.id === "normalize-prepare")
    return { modelId: input.modelId, messages: input.messages, options: input.options };
  if (frame.params.handler.id === "normalize-complete") return { output: input.output };
  const parentRunId = frame.params.scope.runId;
  let childSpec, childAdmission;
  if (
    frame.params.handler.id === "request-child-loop" &&
    input.model.modelId !== "synthetic-child"
  ) {
    const offered = await effect({ kind: "child.roles", parentRunId });
    const { contextRevision, roles } = offered.result.value;
    if (!roles.length) throw new Error("Missing child control role");
    childSpec = {
      kind: "child.start",
      parentRunId,
      expectedContextRevision: contextRevision,
      delegationKey: "before-transform",
      roleId: roles[0].roleId,
      expectedRoleBindingRevision: roles[0].revision,
      task: "Review the explicit task",
      context: ["Explicit child context"],
    };
    childAdmission = await request("host.effect.admit", {
      instanceId,
      occurrenceId: frame.params.occurrenceId,
      remainingMs: 10000,
      effect: childSpec,
    });
  }
  const initial = await effect({
    kind: "model.request",
    turnId: input.turnId,
    contextRevision: input.contextRevision,
    messages: input.conversation,
    tools: input.tools.map((offer) => offer.target),
    options: { effort: null, maxOutputTokens: input.model.options.maxOutputTokens },
  });
  if (childAdmission) {
    const execute = await request("host.effect.execute", {
      instanceId,
      occurrenceId: frame.params.occurrenceId,
      actionId: childAdmission.actionId,
      actionRevision: childAdmission.actionRevision,
      remainingMs: 10000,
    }).catch((error) => ({ refused: error.message }));
    if (initial.result.status === "completed") {
      if (execute.status !== "completed") throw new Error(JSON.stringify(execute));
      const child = await effect({
        kind: "child.await",
        parentRunId,
        childRunId: execute.value.child.execution.runId,
      });
      if (child.result.status !== "completed") throw new Error(JSON.stringify(child));
      return { status: "completed", finalText: "done" };
    }
    const admit = await effect({ ...childSpec, delegationKey: "after-transform" }).catch(
      (error) => ({ refused: error.message }),
    );
    return {
      status: "completed",
      finalText: JSON.stringify({ ...initial.result, child: { execute, admit } }),
    };
  }
  if (["request-loop", "request-child-loop"].includes(frame.params.handler.id))
    return {
      status: "completed",
      finalText: initial.result.status === "completed" ? "done" : JSON.stringify(initial.result),
    };
  if (initial.result.status !== "completed")
    return { status: "failed", reason: JSON.stringify(initial) };
  let staleRefused = false;
  try {
    const stale = await effect({
      kind: "tool.call",
      turnId: input.turnId,
      callId: "stale-call",
      tool: {
        kind: "extension",
        reference: { registrationId: "stale", expectedRevision: "stale" },
      },
      arguments: {},
    });
    staleRefused = stale.result.status === "refused";
  } catch {
    staleRefused = true;
  }
  let staleModelRefused = false;
  try {
    const stale = await effect({
      kind: "model.request",
      turnId: input.turnId,
      contextRevision: input.contextRevision,
      messages: input.conversation,
      tools: [{ kind: "core", id: "not-admitted" }],
      options: { effort: null, maxOutputTokens: 1 },
    });
    staleModelRefused = stale.result.status === "refused";
  } catch {
    staleModelRefused = true;
  }
  const tool = input.tools.find(
    (offer) => offer.target.kind === "core" && offer.target.id === "edit",
  );
  const result = await effect({
    kind: "tool.call",
    turnId: input.turnId,
    callId: "plugin-edit",
    tool: tool.target,
    arguments: {
      path: "note.txt",
      expectedRevision: `sha256:${createHash("sha256").update("before").digest("hex")}`,
      replacement: "after",
    },
  });
  if (
    input.conversation.some((message) => message.kind === "user" && message.text === "needs-input")
  )
    return { status: "needs-input", question: "Which file next?" };
  return {
    status: "completed",
    finalText: JSON.stringify({
      staleRefused,
      staleModelRefused,
      tool: result.result,
      replay: result.replay,
      model: initial.result,
    }),
  };
}
