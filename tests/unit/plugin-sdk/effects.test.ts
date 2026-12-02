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
