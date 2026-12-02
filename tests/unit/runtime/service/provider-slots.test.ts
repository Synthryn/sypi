import { expect, it } from "vitest";
import { providerSlots } from "../../../../packages/runtime/src/service/application/queued-execution.ts";

const profile = (providerRequests: number) => ({
  roles: [],
  limits: { providerRequests, active: 2, queued: 8, total: 16 },
});

it("a profile's provider-request limit still raises a run's share above the user's settings", () => {
  expect(providerSlots(profile(6), 2, 3)).toBe(6);
});

it("the user's in-flight and parallel settings still raise it above a smaller profile limit", () => {
  expect(providerSlots(profile(1), 4, 2)).toBe(4);
  expect(providerSlots(profile(1), 2, 5)).toBe(5);
  expect(providerSlots(profile(1), 2, undefined)).toBe(2);
});
