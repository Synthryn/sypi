import { expect, it } from "vitest";
import { askRoleChain } from "../../../../packages/runtime/src/service/application/role-fallback.ts";
import { parseTransportPolicy } from "../../../../packages/runtime/src/service/application/transport-policy.ts";
import type { SideAnswer } from "../../../../packages/runtime/src/service/side-question.ts";
import type { ModelFallbackPolicy } from "../../../../packages/runtime/src/sessions/provider-fallback.ts";

const provider = (name: string) => ({
  credentialReference: `cred-${name}`,
  modelReference: `ref-${name}`,
  selection: { model: name },
  fetcher: fetch,
});
const ref = (name: string) => ({
  credentialReference: `cred-${name}`,
  modelReference: `ref-${name}`,
});
const names = ["own", "roleA", "roleB", "shared"].map(provider);

function context(policy: ModelFallbackPolicy) {
  return {
    providerForRole: () => names[0],
    providers: names,
    requestTuning: undefined,
    accounts: { supportedWindow: () => undefined },
    modelFallback: { policy },
  } as never;
}
const failing = (answers: Record<string, SideAnswer>) => {
  const tried: string[] = [];
  return {
    tried,
    ask: async (p: { selection: { model: string } }) => {
      tried.push(p.selection.model);
      return answers[p.selection.model] ?? { status: "failed", reason: "down" };
    },
  };
};
const policy: ModelFallbackPolicy = {
  chain: [ref("shared")],
  roleChains: { fast: [ref("roleA"), ref("roleB")] },
  revert: "next-turn",
  on: "all",
};

it("a role with its own chain uses it, not the shared chain", async () => {
  const run = failing({ roleB: { status: "answered", text: "hi" } });
  const answer = await askRoleChain(context(policy), {} as never, "fast", run.ask);
  expect(answer).toEqual({ status: "answered", text: "hi" });
  expect(run.tried).toEqual(["own", "roleA", "roleB"]);
});

it("a role without a chain, and a request on no role, use the shared chain", async () => {
  for (const role of ["plan", undefined] as const) {
    const run = failing({ shared: { status: "answered", text: "ok" } });
    await askRoleChain(context(policy), {} as never, role, run.ask);
    expect(run.tried).toEqual(["own", "shared"]);
  }
});

it("an answer or a cancel ends the chain at once", async () => {
  const answered = failing({ own: { status: "answered", text: "first" } });
  await askRoleChain(context(policy), {} as never, "fast", answered.ask);
  expect(answered.tried).toEqual(["own"]);
  const cancelled = failing({ own: { status: "cancelled" } });
  await askRoleChain(context(policy), {} as never, "fast", cancelled.ask);
  expect(cancelled.tried).toEqual(["own"]);
});

it("the policy takes role chains of known roles and refuses an unknown role or a bad step", () => {
  const base = { chain: [], revert: "stay", on: "all" };
  const good = parseTransportPolicy({
    modelFallback: { ...base, roleChains: { fast: [ref("roleA")] } },
  });
  expect(good).toMatchObject({ modelFallback: { roleChains: { fast: [ref("roleA")] } } });
  expect(parseTransportPolicy({ modelFallback: { ...base, roleChains: { nope: [] } } })).toBe(
    "invalid model fallback",
  );
  expect(
    parseTransportPolicy({ modelFallback: { ...base, roleChains: { fast: [{ model: "x" }] } } }),
  ).toBe("invalid model fallback");
});

it("looks up its first model read-only, under the asking session's key", async () => {
  const lookups: unknown[][] = [];
  const ctx = {
    ...(context(policy) as object),
    providerForRole: (...args: unknown[]) => (lookups.push(args), names[0]),
  } as never;
  await askRoleChain(ctx, {} as never, "fast", failing({}).ask, "s1");
  expect(lookups[0]?.[3]).toEqual({ key: "s1", peek: true });
});
