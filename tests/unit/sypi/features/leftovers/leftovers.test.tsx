import { afterEach, describe, expect, it } from "vitest";
import type { ControlResult } from "../../../../../apps/sypi/src/runtime/control.ts";
import {
  createLeftoverSource,
  type LeftoverCall,
} from "../../../../../apps/sypi/src/runtime/leftovers.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { leftoversFeature } from "../../../../../apps/sypi/src/features/leftovers/index.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

const EDIT = { id: "a1", branch: "sypi/child-aaaa", files: ["src/a.ts", "src/b.ts"], stat: "" };
const NOTES = { id: "b2", branch: "sypi/child-bbbb", files: ["notes.md"], stat: "" };

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const calls: [string, string][] = [];
  let reply: ControlResult = { ok: true };
  const call: LeftoverCall = (_method, params) => {
    calls.push([params.action, params.id]);
    return Promise.resolve(reply);
  };
  const source = createLeftoverSource(call);
  const { feature, control } = leftoversFeature({ source });
  mounted = await mountFeature(feature, ["stop"], { settings });
  return {
    ...mounted,
    source,
    control,
    calls,
    failWith: (reason: string) => (reply = { ok: false, reason }),
    keep: async (...items: (typeof EDIT)[]) => {
      source.items.set(items);
      await mounted?.settle();
    },
  };
}

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("interrupted isolated work", () => {
  it("shows nothing until the runtime keeps a leftover, then each with Apply and Discard", async () => {
    const t = await mount();
    expect(t.view.frame()).not.toContain("Apply");
    await t.keep(EDIT, NOTES);
    expect(t.view.frame()).toContain("sypi/child-aaaa \u00b7 2 files");
    expect(t.view.frame()).toContain("sypi/child-bbbb \u00b7 1 files");
    expect(t.view.frame()).toContain("Apply");
    expect(t.view.frame()).toContain("Discard");
  });

  it("applying one asks the runtime for exactly that leftover and drops it from the card", async () => {
    const t = await mount();
    await t.keep(EDIT, NOTES);
    expect(await t.control.settle("apply", ["a1"])).toEqual({ ok: true });
    await t.settle();
    expect(t.calls).toEqual([["apply", "a1"]]);
    expect(t.view.frame()).not.toContain("sypi/child-aaaa");
    expect(t.view.frame()).toContain("sypi/child-bbbb");
  });

  it("the slash actions settle every leftover", async () => {
    const t = await mount();
    await t.keep(EDIT, NOTES);
    expect(await t.actions.run("leftovers.discard")).toEqual({ ok: true });
    expect(t.calls).toEqual([
      ["discard", "a1"],
      ["discard", "b2"],
    ]);
    await t.settle();
    expect(t.view.frame()).not.toContain("Discard");
  });

  it("a refusal keeps the leftover and says why", async () => {
    const t = await mount();
    await t.keep(EDIT);
    t.failWith("the child's changes do not apply");
    await t.control.settle("apply", ["a1"]);
    await t.settle();
    expect(t.view.frame()).toContain("sypi/child-aaaa");
    expect(t.view.frame()).toContain("Not settled: the child's changes do not apply");
  });

  it("labels and the switch are settings applied live", async () => {
    const t = await mount();
    await t.keep(EDIT);
    t.config.set(configWith({ leftovers: { applyLabel: "Merge", row: "{branch}: {files}" } }));
    await t.settle();
    expect(t.view.frame()).toContain("Merge");
    expect(t.view.frame()).toContain("sypi/child-aaaa: src/a.ts, src/b.ts");
    t.config.set(configWith({ leftovers: { enabled: false } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("Merge");
  });
});
