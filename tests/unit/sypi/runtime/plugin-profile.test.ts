import { describe, expect, it } from "vitest";
import { peerPluginProfile } from "../../../../apps/sypi/src/runtime/plugin-profile.ts";

function fakePeer() {
  const calls: string[] = [];
  let hostLayout: unknown;
  let dirty = false;
  let saved: { status: string; error?: string } = { status: "saved" };
  const peer = {
    openDraft: (id: string) => {
      calls.push(`open:${id}`);
      return Promise.resolve();
    },
    getPluginExecutionOrder: () =>
      Promise.resolve({ order: [], conflicts: ["Unavailable plugin: a/b"] }),
    setPluginExecutionOrder: (_id: string, order: unknown[]) => {
      calls.push(`order:${order.length}`);
      dirty = true;
      return Promise.resolve();
    },
    setAppearanceSettings: (_id: string, patch: { updates: { hostLayout: unknown } }) => {
      hostLayout = patch.updates.hostLayout;
      dirty = true;
      return Promise.resolve();
    },
    resolveDraft: () => ({ sections: { appearance: { values: { hostLayout } } } }),
    hasUnsavedChanges: () => dirty,
    saveDraft: () => {
      dirty = false;
      return Promise.resolve(saved);
    },
  };
  return {
    peer: peer as never,
    calls,
    setLayout: (value: unknown) => void (hostLayout = value),
    failSave: (error: string) => void (saved = { status: "invalid", error }),
  };
}

describe("plugin choices through the profile draft", () => {
  it("opens the draft once and reads and writes order and layout through it", async () => {
    const f = fakePeer();
    const source = peerPluginProfile(f.peer, () => "work");
    expect(await source.order()).toEqual({
      ok: true,
      order: [],
      conflicts: ["Unavailable plugin: a/b"],
    });
    await source.setOrder([{ origin: "o", packageId: "p" }]);
    expect(f.calls).toEqual(["open:work", "order:1"]);
    const layout = [{ slot: "left" as const, contents: [], collapsed: true }];
    expect(await source.setLayout(layout)).toEqual({ ok: true, layout });
    expect(source.dirty()).toBe(true);
    expect(await source.save()).toEqual({ ok: true });
    expect(source.dirty()).toBe(false);
  });

  it("opens the draft once when the first reads run together, so none is superseded", async () => {
    const f = fakePeer();
    const source = peerPluginProfile(f.peer, () => "work");
    await Promise.all([source.order(), source.layout(), source.layout()]);
    expect(f.calls).toEqual(["open:work"]);
  });

  it("reports an invalid stored layout, a refused save and a missing profile", async () => {
    const f = fakePeer();
    const source = peerPluginProfile(f.peer, () => "work");
    f.setLayout("garbage");
    expect(await source.layout()).toEqual({
      ok: false,
      reason: "the profile holds an invalid plugin layout",
    });
    f.failSave("name taken");
    expect(await source.save()).toEqual({ ok: false, reason: "name taken" });
    const closed = peerPluginProfile(f.peer, () => undefined);
    expect(await closed.order()).toEqual({ ok: false, reason: "no profile is open" });
    expect(closed.dirty()).toBe(false);
  });
});
