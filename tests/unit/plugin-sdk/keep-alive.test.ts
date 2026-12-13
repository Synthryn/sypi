import { expect, it, vi } from "vitest";
import type { HostRequest } from "../../../packages/plugin-sdk/src/effects.ts";
import { keepAlive } from "../../../packages/plugin-sdk/src/keep-alive.ts";

const fake = () => {
  const request = vi.fn<HostRequest>(
    async (method) => (method === "host.keepAlive" ? { holdId: "h1" } : {}) as never,
  );
  return request;
};

it("takes a hold with the reason and releases it once, however often release is called", async () => {
  const request = fake();
  const hold = await keepAlive(request, "inst", "relay listening");
  expect(request).toHaveBeenCalledWith("host.keepAlive", {
    instanceId: "inst",
    reason: "relay listening",
  });
  await Promise.all([hold.release(), hold.release()]);
  await hold.release();
  const releases = request.mock.calls.filter(([method]) => method === "host.keepAlive.release");
  expect(releases).toEqual([["host.keepAlive.release", { instanceId: "inst", holdId: "h1" }]]);
});
