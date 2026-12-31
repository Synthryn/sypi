import assert from "node:assert/strict";

const REFUSALS = {
  "worktree isolation is not available": "refused-isolation-off",
};

export async function exerciseChildren(frame, request, instanceId) {
  const parentRunId = frame.params.scope.runId;
  const effect = async (spec) => {
    const admitted = await request("host.effect.admit", {
      instanceId,
      occurrenceId: frame.params.occurrenceId,
      remainingMs: 10000,
      effect: spec,
    });
    return request("host.effect.execute", {
      instanceId,
      occurrenceId: frame.params.occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: 10000,
    });
  };
  const mode = frame.params.input.marker;
  const offered = await effect({ kind: "child.roles", parentRunId });
  if (mode === "child-depth") {
    assert.equal(offered.status, "refused");
    assert.match(offered.reason, /depth-limit/);
    return "depth-refused";
  }
  assert.equal(offered.status, "completed");
  const { contextRevision, roles, effectiveLimits } = offered.value;
  if (roles.length === 0) return "no-child-roles";
  if (mode === "child-roles") return `roles:${roles.map((role) => role.roleId).join(",")}`;
  const isolated = mode === "child-isolated";
  const one = mode === "child-one";
  const detached = mode === "child-detached";
  const background = mode === "child-background" || detached;
  const start = (index) =>
    effect({
      kind: "child.start",
      parentRunId,
      expectedContextRevision: contextRevision,
      delegationKey: `child-${index}`,
      roleId: roles[0].roleId,
      expectedRoleBindingRevision: roles[0].revision,
      task: `Review child ${index}`,
      context: ["Explicit child context"],
      ...(isolated ? { isolation: "worktree" } : {}),
      ...(detached ? { detached: true } : background ? { background: true } : {}),
    });
  const first = await start(0);
  if (background) {
    assert.equal(first.status, "completed");
    return "background-started";
  }
  // The tool's output marker is short, so each known refusal reason maps to its own marker.
  if ((isolated || one) && first.status === "refused")
    return REFUSALS[first.reason] ?? "refused-other";
  if (isolated || one) {
    assert.equal(first.status, "completed");
    const done = await effect({
      kind: "child.await",
      parentRunId,
      childRunId: first.value.child.execution.runId,
    });
    assert.equal(done.status, "completed");
    return isolated ? "isolated-completed" : "one-completed";
  }
  if (mode === "child-unbound") {
    assert.equal(first.status, "refused");
    assert.match(first.reason, /binding is unavailable/);
    return "unbound-refused";
  }
  if (mode === "child-authority") {
    assert.equal(first.status, "refused");
    assert.match(first.reason, /authority/);
    return "authority-refused";
  }
  assert.equal(first.status, "completed");
  const second = await start(1);
  assert.equal(second.status, "completed");
  const children = [first.value, second.value];
  if (mode === "child-limits") {
    assert.equal(effectiveLimits.active, 2);
    assert.equal(effectiveLimits.queued, 1);
    const third = await start(2);
    assert.equal(third.status, "completed");
    assert.equal(third.value.lifecycle, "queued");
    children.push(third.value);
    const fourth = await start(3);
    assert.equal(fourth.status, "refused");
    assert.match(fourth.reason, /active\/queued\/total limits/);
  }
  const completed = await Promise.all(
    children.map((child) =>
      effect({ kind: "child.await", parentRunId, childRunId: child.child.execution.runId }),
    ),
  );
  for (const result of completed) {
    assert.equal(result.status, "completed");
    assert.equal(result.value.outcome, "completed");
  }
  if (mode === "child-drain-consent") {
    const afterDrain = await start(2);
    assert.equal(afterDrain.status, "completed");
    const joined = await effect({
      kind: "child.await",
      parentRunId,
      childRunId: afterDrain.value.child.execution.runId,
    });
    assert.equal(joined.status, "completed");
    assert.equal(joined.value.outcome, "completed");
    const written = await effect({
      kind: "state.compare-exchange",
      key: "after-drain",
      expectedRevision: null,
      value: "consented",
    });
    assert.equal(written.status, "completed");
  }
  const receipt = await effect({
    kind: "child.handoff",
    parentRunId,
    childRunId: first.value.child.execution.runId,
    expectedContextRevision: contextRevision,
    expectedResultRevision: completed[0].value.result.revision,
    handoffKey: "review-handoff",
    summary: "Reviewed child handoff sentinel",
  });
  assert.equal(receipt.status, "completed");
  return mode === "child-limits" ? "limits-disclosed" : "parallel-completed";
}
