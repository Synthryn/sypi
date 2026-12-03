import { expect, it } from "vitest";
import { trackEffects, type HostRequest } from "../../../packages/plugin-sdk/src/effects.ts";

type Reply = { status: string; effects: string } | Error;
const fake =
  (reply: Reply): HostRequest =>
  async () => {
    if (reply instanceof Error) throw reply;
    return reply as never;
  };
const run = async (reply: Reply, occurrenceId = "o1") => {
  const tracker = trackEffects(fake(reply));
  await tracker.request("host.effect.execute", { occurrenceId } as never).catch(() => undefined);
  return tracker;
};

it("reports no effects when the host refused before running anything", async () => {
  const tracker = await run({ status: "refused", effects: "none" });
  expect(tracker.effects("o1")).toBe("none");
});

it("reports no effects when the call never reached an effect", async () => {
  expect(trackEffects(fake({ status: "completed", effects: "none" })).effects("o1")).toBe("none");
  expect((await run(new Error("host.effect.admit: refused"))).effects("o1")).toBe("none");
});

it("reports unknown effects after a completed or partly run effect, only for that occurrence", async () => {
  const done = await run({ status: "completed", effects: "known" });
  expect(done.effects("o1")).toBe("unknown");
  expect(done.effects("o2")).toBe("none");
  expect((await run({ status: "failed", effects: "unknown" })).effects("o1")).toBe("unknown");
});

it("reports unknown effects when the execute deadline passes", async () => {
  expect((await run(new Error("host.effect.execute: deadline"))).effects("o1")).toBe("unknown");
});

it("forgets an occurrence once it finishes", async () => {
  const tracker = await run({ status: "completed", effects: "known" });
  tracker.finish("o1");
  expect(tracker.effects("o1")).toBe("none");
});

const actionHost: HostRequest = async (method, params) =>
  (method === "host.effect.admit"
    ? { actionId: `a-${(params as { effect: { kind: string } }).effect.kind}` }
    : { status: "completed", effects: "known" }) as never;
const step = async (tracker: ReturnType<typeof trackEffects>, kind: string) => {
  await tracker.request("host.effect.admit", { occurrenceId: "o1", effect: { kind } } as never);
  await tracker.request("host.effect.execute", {
    occurrenceId: "o1",
    actionId: `a-${kind}`,
  } as never);
};

it("a completed read leaves a later failure with no effects, a write does not", async () => {
  const reading = trackEffects(actionHost);
  await step(reading, "state.read");
  expect(reading.effects("o1")).toBe("none");
  await step(reading, "state.compare-exchange");
  expect(reading.effects("o1")).toBe("unknown");
});
