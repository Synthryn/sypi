import { expect, it } from "vitest";
import { expectChildRoles, expectChildSnapshot } from "../../../packages/plugin-sdk/src/child.ts";

const role = {
  origin: "local:x",
  packageId: "x",
  contributionId: "c",
  roleId: "advisor",
  revision: "r1",
  label: "Advisor",
  credentialReference: "cred",
  modelReference: "model",
  effort: null,
  instructions: "",
  tools: [{ kind: "core", id: "read" }],
  fileGrantIds: [],
};
const limits = { providerRequests: 2, active: 2, queued: 8, total: 16 };
const ref = {
  identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
  submissionId: "sub",
  execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
};
const snapshot = {
  child: ref,
  parent: ref,
  role,
  version: "1",
  lifecycle: "terminal",
  outcome: "completed",
  retirement: "quiescent",
  result: { revision: "v", text: "done" },
};

it("returns the roles and effective limits the host offered", () => {
  const offered = expectChildRoles({
    parentRunId: "run",
    contextRevision: "ctx",
    roles: [role],
    effectiveLimits: limits,
  });
  expect(offered.roles[0]?.roleId).toBe("advisor");
  expect(offered.effectiveLimits.active).toBe(2);
});

it("refuses a roles answer without limits or with a malformed role", () => {
  const base = { parentRunId: "run", contextRevision: "ctx", roles: [role] };
  expect(() => expectChildRoles(base)).toThrow(TypeError);
  expect(() =>
    expectChildRoles({ ...base, roles: [{ ...role, tools: "all" }], effectiveLimits: limits }),
  ).toThrow(TypeError);
  expect(() => expectChildRoles(null)).toThrow(TypeError);
});

it("returns a child's snapshot and refuses one that lacks its run", () => {
  expect(expectChildSnapshot(snapshot).result?.text).toBe("done");
  expect(() => expectChildSnapshot({ ...snapshot, child: { submissionId: "sub" } })).toThrow(
    TypeError,
  );
  expect(() => expectChildSnapshot({ ...snapshot, lifecycle: "done" })).toThrow(TypeError);
});
