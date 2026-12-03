import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import type { PluginObserverInput } from "sypi/sdk/hooks";
import { expect, it } from "vitest";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { captureContributionDelivery } from "../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/nodes.ts";
import { Suggest, tidy } from "../src/suggest.ts";

const instance = {
  instanceId: "i",
  generation: "g",
  package: { id: "prompt-suggest" },
} as unknown as PluginHostInstance;
const scope = {
  runtimeId: "r",
  historyId: "h",
  sessionId: "s",
  profileId: "p",
  runId: "run",
  operationId: "o",
  generation: "g",
  configRevision: "c",
} as PluginHostScope;
const event = (phase: string, extra: Record<string, unknown> = {}) =>
  ({
    phase,
    outcome: "completed",
    context: { kind: "operation", scope },
    ...extra,
  }) as unknown as PluginObserverInput;
const said = (role: string, text: string) =>
  event("message.committed", { message: { role, text } });

function app(settings: unknown, answers: (string | Error)[] = ["run the tests"]) {
  const submitted: Record<string, unknown>[] = [];
  const panels: Node[][] = [];
  const deliveries: unknown[] = [];
  let last: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      return { actionId: "a", actionRevision: "r", remainingMs: 1 };
    }
    if (last["kind"] === "presentation.publish") {
      const d = last["delivery"] as { view: { root: { children: Node[] } } };
      panels.push(d.view.root.children);
      deliveries.push(d);
      return { status: "completed", value: { revision: `v${panels.length}` } };
    }
    submitted.push(last);
    const a = answers.shift() ?? "";
    return a instanceof Error
      ? { status: "refused", reason: a.message, value: null }
      : { status: "completed", value: { text: a } };
  }) as Request;
  const suggest = new Suggest(
    new Host(instance, request),
    { registrationId: "v", revision: "v0" },
    async () => settings,
  );
  return { suggest, submitted, panels, deliveries };
}
const talk = async (t: ReturnType<typeof app>) => {
  await t.suggest.observe("o", said("user", "add a login page"));
  await t.suggest.observe("o", said("assistant", "Done, login page added."));
  await t.suggest.observe("o", event("run.settled"));
};

it("sends nothing while off, and asks the fast model for a short guess when on", async () => {
  const off = app({ enabled: false });
  await talk(off);
  expect(off.submitted).toHaveLength(0);
  expect(off.panels).toHaveLength(0);
  const on = app({ enabled: true });
  await talk(on);
  expect(on.submitted).toHaveLength(1);
  expect(on.submitted[0]).toMatchObject({
    kind: "model.submit",
    admission: "read-only",
    role: "fast",
  });
  expect(String(on.submitted[0]?.["text"])).toContain("Done, login page added.");
  const nodes = on.panels.at(-1) ?? [];
  expect(nodes.map((n) => n.nodeId)).toContain("client:insert:payload:suggestion");
  expect(nodes.find((n) => n.nodeId === "payload:suggestion")).toMatchObject({
    text: "run the tests",
  });
});

it("shows no button when the model has no real guess, and clears the old one when a run starts", async () => {
  const t = app({ enabled: true }, ["NONE", "second guess"]);
  await talk(t);
  expect(t.panels.at(-1)?.map((n) => n.nodeId)).toEqual(["status"]);
  await talk(t);
  expect(t.panels.at(-1)?.map((n) => n.nodeId)).toContain("client:insert:payload:suggestion");
  await t.suggest.observe("o", event("run.started"));
  expect(t.panels.at(-1)?.map((n) => n.nodeId)).toEqual(["status"]);
});

it("does not guess after a failed or cancelled run, or with no reply to go on", async () => {
  const t = app({ enabled: true });
  await t.suggest.observe("o", event("run.settled"));
  await t.suggest.observe("o", said("assistant", "partial"));
  await t.suggest.observe("o", event("run.settled", { outcome: "failed" }));
  await t.suggest.observe("o", event("run.settled", { outcome: "cancelled" }));
  expect(t.submitted).toHaveLength(0);
});

it("reports a model call the host refuses instead of showing a guess", async () => {
  const t = app({ enabled: true }, [new Error("observer-not-allowed")]);
  await t.suggest.observe("o", said("assistant", "hello"));
  await expect(t.suggest.observe("o", event("run.settled"))).rejects.toThrow(
    /refused \(observer-not-allowed\)/,
  );
  expect(t.panels).toHaveLength(0);
});

it("keeps each session's conversation apart", async () => {
  const t = app({ enabled: true });
  await t.suggest.observe("o", said("assistant", "from session s"));
  const other = { ...scope, sessionId: "t" };
  await t.suggest.observe("o", {
    ...event("run.settled"),
    context: { kind: "operation", scope: other },
  } as PluginObserverInput);
  expect(t.submitted).toHaveLength(0);
});

it("tidies a reply to one unquoted line within the limit", () => {
  expect(tidy('"run the tests"\nbecause…', 50)).toBe("run the tests");
  expect(tidy("none", 50)).toBe("");
  expect(tidy("x".repeat(100), 20).length).toBeLessThanOrEqual(20);
});

it("publishes panels the host's delivery checks accept, with and without a guess", async () => {
  const t = app({ enabled: true });
  await t.suggest.observe("o", event("run.started"));
  await talk(t);
  expect(t.deliveries).toHaveLength(2);
  for (const d of t.deliveries)
    expect(captureContributionDelivery(d, portableContributionMode)).toBeDefined();
});
