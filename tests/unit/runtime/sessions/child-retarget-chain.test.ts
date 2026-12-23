import { expect, test } from "vitest";
import { caller, fixture, gate } from "./child-work.fixture.ts";
import { eventually } from "../../../helpers/eventually.ts";

const chosen = { credentialReference: "chosen-account", modelReference: "chosen-model" };
const alternate = { credentialReference: "alt-account", modelReference: "alt-model" };

/** Starts a running child and a queued one, moves the queued one to `chosen`, and lets both run. */
async function retargeted(fallbacks: { review: (typeof alternate)[] }, failChosen: boolean) {
  const tried: string[] = [];
  const hold = gate<void>();
  const f = await fixture({
    active: 1,
    fallbacks,
    execute: async (_admitted, binding) => {
      tried.push(binding.modelReference);
      if (tried.length === 1) await hold.promise;
      return failChosen && binding.modelReference === "chosen-model"
        ? { outcome: "failed", text: null, retirement: "quiescent", failure: "rate-limit" }
        : { outcome: "completed", text: "done", retirement: "quiescent" };
    },
  });
  try {
    await f.children.start(f.start("one"), caller, () => {});
    const second = await f.children.start(f.start("two"), caller, () => {});
    f.children.retarget(second.child.execution.runId, chosen, null);
    hold.resolve();
    await f.children.join(f.parent.execution.runId);
    const children = await f.journal.children.read(f.parent.execution.runId);
    return {
      tried,
      second: children.find((c) => c.child.execution.runId === second.child.execution.runId),
    };
  } finally {
    hold.resolve();
    await f.close();
  }
}

test("after a retarget a provider failure falls back to a different model, reported as served", async () => {
  const { tried, second } = await retargeted({ review: [chosen, alternate] }, true);
  expect(tried).toEqual(["role-model", "chosen-model", "alt-model"]);
  expect(second?.served).toEqual({
    model: "alt-model",
    fellBackFrom: [{ model: "chosen-model", reason: "rate-limit" }],
  });
});

test("a retargeted child with no fallbacks reports the model it ran on", async () => {
  const { tried, second } = await retargeted({ review: [chosen] }, false);
  expect(tried).toEqual(["role-model", "chosen-model"]);
  expect(second?.served).toEqual({ model: "chosen-model", fellBackFrom: [] });
});

test("a retarget to a binding the child already ran on is refused and leaves no next choice", async () => {
  const tried: string[] = [];
  const hold = gate<void>();
  const f = await fixture({
    active: 1,
    fallbacks: { review: [alternate] },
    execute: async (_admitted, binding) => {
      tried.push(binding.modelReference);
      if (tried.length === 1) await hold.promise;
      return binding.modelReference === "role-model"
        ? { outcome: "failed", text: null, retirement: "quiescent", failure: "rate-limit" }
        : { outcome: "completed", text: "done", retirement: "quiescent" };
    },
  });
  try {
    const first = await f.children.start(f.start("one"), caller, () => {});
    const run = first.child.execution.runId;
    await eventually(() => expect(tried).toEqual(["role-model"]));
    expect(f.children.retargetable(run)?.current.modelReference).toBe("role-model");
    expect(() =>
      f.children.retarget(
        run,
        { credentialReference: "role-account", modelReference: "role-model" },
        "high",
      ),
    ).toThrow(/already ran/u);
    expect(f.children.retargetable(run)?.next).toBeUndefined();
    hold.resolve();
    await f.children.join(f.parent.execution.runId);
    expect(tried).toEqual(["role-model", "alt-model"]);
  } finally {
    hold.resolve();
    await f.close();
  }
});
