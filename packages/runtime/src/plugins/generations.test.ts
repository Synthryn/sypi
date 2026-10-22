import { expect, it } from "vitest";
import { PluginGenerationRegistry, type GenerationPurpose } from "./generations.ts";

it("retired generation cannot acquire new leases", () => {
  const registry = new PluginGenerationRegistry();
  const first = { revision: "one", packages: [] };
  registry.commit(first, [], () => first);
  const purposes: GenerationPurpose[] = [
    "invocation",
    "callback",
    "queued-work",
    "resource",
    "state-writer",
  ];
  const leases = purposes.map((purpose) => registry.acquire("one", purpose, "owner", "/state"));
  const next = { revision: "two", packages: [] };
  registry.commit(next, [], () => next);
  expect(() => registry.retire("one")).toThrow("not drained");
  for (const lease of leases) {
    lease.release();
    lease.release();
  }
  expect(registry.drainStatus("one").drained).toBe(true);
  expect(registry.drainStatus("one").retired).toBe(false);
  expect(registry.retire("one")).toEqual({ generation: "one", status: "retired" });
  for (const purpose of purposes)
    expect(() => registry.acquire("one", purpose, "owner", "/state")).toThrow("retired");
  const control = registry.acquire("two", "invocation");
  expect(control.generation.graph.revision).toBe("two");
  control.release();
});

it("failed publication leaves the old selection and leases intact", () => {
  const registry = new PluginGenerationRegistry();
  const first = { revision: "one", packages: [] };
  registry.commit(first, [], () => first);
  expect(() =>
    registry.commit({ revision: "two", packages: [] }, [], () => {
      throw new Error("commit conflict");
    }),
  ).toThrow("commit conflict");
  expect(registry.current().graph.revision).toBe("one");
  const lease = registry.acquire("one", "callback");
  lease.release();
});
