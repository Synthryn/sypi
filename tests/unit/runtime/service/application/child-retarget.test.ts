import { describe, expect, it } from "vitest";
import { AddressError } from "../../../../../packages/runtime/src/addresses/types.ts";
import { retargetChild } from "../../../../../packages/runtime/src/service/application/child-retarget.ts";
import type { RuntimeContext } from "../../../../../packages/runtime/src/service/application/context.ts";

const provider = (credentialReference: string, model: string, effort?: string) => ({
  kind: "chat-completions",
  credentialReference,
  modelReference: `${credentialReference}-${model}`,
  selection: { model },
  ...(effort === undefined ? {} : { thinking: { effort } }),
});

const alpha = provider("a", "alpha");
const alphaHigh = provider("b", "alpha", "high");
const beta = provider("a", "beta");
const gamma = provider("a", "gamma");
const agent = { ...provider("c", "agent"), kind: "acp" };
const agentTwo = { ...provider("d", "agent-two"), kind: "acp" };

/** A runtime that knows four bindings; the profile allows all but `gamma`. */
function context(current: unknown = alpha) {
  const calls: unknown[] = [];
  const ctx = {
    providers: [alpha, alphaHigh, beta, gamma, agent, agentTwo],
    childWork: {
      retargetable: (id: string) =>
        id === "live" ? { current, allowed: [alpha, alphaHigh, beta, agent, agentTwo] } : undefined,
      retarget: (id: string, binding: unknown, effort: unknown) =>
        calls.push([id, binding, effort]),
    },
  } as unknown as RuntimeContext;
  return { ctx, calls };
}

describe("moving a child to another model", () => {
  it("moves to an allowed model and refuses one the profile does not allow", () => {
    const { ctx, calls } = context();
    expect(retargetChild(ctx, "live", { model: "beta" })).toContain("beta");
    expect(calls).toEqual([["live", beta, null]]);
    expect(() => retargetChild(ctx, "live", { model: "gamma" })).toThrow(/allowed: alpha, beta/u);
    expect(() => retargetChild(ctx, "live", { model: "unknown" })).toThrow(AddressError);
    expect(calls).toHaveLength(1);
  });

  it("changes effort to one the current model is configured with, else refuses", () => {
    const { ctx, calls } = context();
    expect(retargetChild(ctx, "live", { effort: "high" })).toContain("effort high");
    expect(calls).toEqual([["live", alphaHigh, "high"]]);
    expect(() => retargetChild(ctx, "live", { effort: "low" })).toThrow(/no low effort/u);
  });

  it("never moves a normal child onto an ACP agent, but a child already on one may move between them", () => {
    const normal = context();
    expect(() => retargetChild(normal.ctx, "live", { model: "agent" })).toThrow(
      /allowed: alpha, beta/u,
    );
    expect(normal.calls).toEqual([]);
    const onAgent = context(agent);
    retargetChild(onAgent.ctx, "live", { model: "agent-two" });
    expect(onAgent.calls).toEqual([["live", agentTwo, null]]);
  });

  it("refuses a child that is not running or queued", () => {
    expect(() => retargetChild(context().ctx, "gone", { model: "beta" })).toThrow(
      /not running or queued/u,
    );
  });
});
