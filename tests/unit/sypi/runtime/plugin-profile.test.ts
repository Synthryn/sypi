import { describe, expect, it } from "vitest";
import { StaleProfileReply } from "../../../../packages/client/src/remote-profile-peer/peer-state.ts";
import { peerPluginProfile } from "../../../../apps/sypi/src/runtime/plugin-profile.ts";

type OrderReply = () => Promise<{ order: never[]; conflicts: string[] }>;

const resolvedOrder: OrderReply = () =>
  Promise.resolve({ order: [], conflicts: ["Unavailable plugin: a/b"] });

function fakePeer(orderReply: OrderReply = resolvedOrder) {
  const calls: string[] = [];
  let hostLayout: unknown;
  let dirty = false;
  let writesSuperseded = false;
  let saved: { status: string; error?: string } = { status: "saved" };
  const peer = {
    openDraft: (id: string) => {
      calls.push(`open:${id}`);
      return Promise.resolve();
    },
    getPluginExecutionOrder: () => {
      calls.push("read-order");
      return orderReply();
    },
    setPluginExecutionOrder: (_id: string, order: unknown[]) => {
      calls.push(`order:${order.length}`);
      if (writesSuperseded) return Promise.reject(new StaleProfileReply());
      dirty = true;
      return Promise.resolve();
    },
    setAppearanceSettings: (_id: string, patch: { updates: { hostLayout: unknown } }) => {
      calls.push("layout");
      if (writesSuperseded) return Promise.reject(new StaleProfileReply());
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
    supersedeWrites: () => void (writesSuperseded = true),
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
    expect(f.calls).toEqual(["open:work", "read-order", "order:1", "read-order"]);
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
    expect(f.calls).toEqual(["open:work", "read-order"]);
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

  it("reads the order again when a newer read superseded the reply", async () => {
    let superseded = 2;
    const f = fakePeer(() =>
      superseded-- > 0 ? Promise.reject(new StaleProfileReply()) : resolvedOrder(),
    );
    const source = peerPluginProfile(f.peer, () => "work");
    expect(await source.order()).toEqual({
      ok: true,
      order: [],
      conflicts: ["Unavailable plugin: a/b"],
    });
    expect(f.calls.filter((call) => call === "read-order")).toHaveLength(3);
  });

  it("stops re-reading a reply that stays superseded and says so in plain words", async () => {
    // Stale for far longer than any sensible bound, then answered, so a read with no bound ends too.
    let superseded = 50;
    const f = fakePeer(() =>
      superseded-- > 0 ? Promise.reject(new StaleProfileReply()) : resolvedOrder(),
    );
    const source = peerPluginProfile(f.peer, () => "work");
    const result = await source.order();
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/kept changing/) });
    expect(result).not.toEqual(
      expect.objectContaining({ reason: expect.stringMatching(/superseded|readback/) }),
    );
    const reads = f.calls.filter((call) => call === "read-order").length;
    expect(reads).toBeGreaterThan(1);
    expect(reads).toBeLessThan(10);
  });

  it("shows a real failure as it is, without reading again", async () => {
    const f = fakePeer(() => Promise.reject(new Error("the runtime refused the read")));
    const source = peerPluginProfile(f.peer, () => "work");
    expect(await source.order()).toEqual({ ok: false, reason: "the runtime refused the read" });
    expect(f.calls.filter((call) => call === "read-order")).toHaveLength(1);
  });

  it("sends a write once when its reply is superseded and re-reads only the readback", async () => {
    let readbackSuperseded = 2;
    const f = fakePeer(() =>
      readbackSuperseded-- > 0 ? Promise.reject(new StaleProfileReply()) : resolvedOrder(),
    );
    const source = peerPluginProfile(f.peer, () => "work");
    expect(await source.setOrder([{ origin: "o", packageId: "p" }])).toEqual({
      ok: true,
      order: [],
      conflicts: ["Unavailable plugin: a/b"],
    });
    expect(f.calls.filter((call) => call.startsWith("order:"))).toEqual(["order:1"]);
    f.supersedeWrites();
    const refused = await source.setOrder([{ origin: "o", packageId: "p" }]);
    expect(refused).toEqual({ ok: false, reason: expect.stringMatching(/kept changing/) });
    const layout = [{ slot: "left" as const, contents: [], collapsed: true }];
    expect(await source.setLayout(layout)).toEqual({
      ok: false,
      reason: expect.stringMatching(/kept changing/),
    });
    expect(f.calls.filter((call) => call.startsWith("order:") || call === "layout")).toEqual([
      "order:1",
      "order:1",
      "layout",
    ]);
  });
});
