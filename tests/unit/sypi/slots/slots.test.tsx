import { render } from "sytui/testing";
import { describe, expect, it } from "vitest";
import {
  createSlotRegistry,
  type SlotRegistry,
  type SlotRender,
} from "../../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider } from "../../../../apps/sypi/src/slots/slot.tsx";

const text =
  (value: string): SlotRender =>
  () => <span>{value}</span>;

function setup(): SlotRegistry {
  const registry = createSlotRegistry();
  registry.declare("composer", text("default composer"));
  registry.declare("sidebar.left", text("left default"));
  registry.declare("sidebar.right", text("right default"));
  registry.declare("approval", text("default approval"));
  registry.declare("tool.card.", text("generic card"));
  registry.declare("tool.card.read", text("read card"));
  return registry;
}

const names = (registry: SlotRegistry, slot: string) =>
  registry.resolve(slot).map((item) => `${item.owner}:${item.kind}`);

function must(result: ReturnType<SlotRegistry["register"]>) {
  if (!result.ok) throw new Error(result.reason);
  return result.registration;
}

describe("slot registry", () => {
  it("draws the default; replace wins by priority then owner, and removing it restores the default", () => {
    const registry = setup();
    expect(names(registry, "composer")).toEqual(["default:default"]);
    const low = must(
      registry.register({
        slot: "composer",
        owner: "pack-b",
        op: { kind: "replace" },
        render: text("b"),
      }),
    );
    const high = must(
      registry.register({
        slot: "composer",
        owner: "pack-a",
        op: { kind: "replace" },
        priority: 5,
        render: text("a"),
      }),
    );
    expect(names(registry, "composer")).toEqual(["pack-a:replace"]);
    high.dispose();
    expect(names(registry, "composer")).toEqual(["pack-b:replace"]);
    low.dispose();
    expect(names(registry, "composer")).toEqual(["default:default"]);
  });

  it("breaks equal priority by owner id so the result never depends on load order", () => {
    const first = setup();
    const second = setup();
    const spec = (owner: string) => ({
      slot: "composer",
      owner,
      op: { kind: "replace" } as const,
      render: text(owner),
    });
    first.register(spec("zeta"));
    first.register(spec("alpha"));
    second.register(spec("alpha"));
    second.register(spec("zeta"));
    expect(names(first, "composer")).toEqual(names(second, "composer"));
    expect(names(first, "composer")).toEqual(["alpha:replace"]);
  });

  it("adds draw around the default by placement and priority", () => {
    const registry = setup();
    registry.register({ slot: "composer", owner: "x", op: { kind: "add" }, render: text("x") });
    registry.register({
      slot: "composer",
      owner: "y",
      op: { kind: "add", placement: "before" },
      render: text("y"),
    });
    registry.register({
      slot: "composer",
      owner: "z",
      op: { kind: "add" },
      priority: 3,
      render: text("z"),
    });
    expect(names(registry, "composer")).toEqual(["y:add", "default:default", "z:add", "x:add"]);
  });

  it("removes a default and moves one to another slot; disposing restores both", () => {
    const registry = setup();
    const removal = must(
      registry.register({ slot: "sidebar.right", owner: "p", op: { kind: "remove" } }),
    );
    expect(names(registry, "sidebar.right")).toEqual([]);
    removal.dispose();
    expect(names(registry, "sidebar.right")).toEqual(["default:default"]);

    const move = must(
      registry.register({
        slot: "sidebar.left",
        owner: "p",
        op: { kind: "move", to: "sidebar.right" },
      }),
    );
    expect(names(registry, "sidebar.left")).toEqual([]);
    expect(names(registry, "sidebar.right")).toEqual(["default:default", "p:moved"]);
    move.dispose();
    expect(names(registry, "sidebar.left")).toEqual(["default:default"]);
    expect(names(registry, "sidebar.right")).toEqual(["default:default"]);
  });

  it("refuses to remove or move protected slots but still allows replacing them", () => {
    const registry = setup();
    for (const slot of ["search", "approval", "stop", "restore-default-layout"]) {
      const removed = registry.register({ slot, owner: "p", op: { kind: "remove" } });
      expect(removed).toEqual({ ok: false, reason: `${slot} is protected and cannot be removed` });
      expect(registry.register({ slot, owner: "p", op: { kind: "move", to: "composer" } }).ok).toBe(
        false,
      );
    }
    expect(names(registry, "approval")).toEqual(["default:default"]);
    // Control: the same operations are fine on an unprotected slot, and replace is allowed on a protected one.
    expect(registry.register({ slot: "composer", owner: "p", op: { kind: "remove" } }).ok).toBe(
      true,
    );
    expect(
      registry.register({
        slot: "approval",
        owner: "p",
        op: { kind: "replace" },
        render: text("mine"),
      }).ok,
    ).toBe(true);
  });

  it("rejects unknown slots, the reserved owner and contributions with nothing to draw", () => {
    const registry = setup();
    expect(registry.register({ slot: "nope", owner: "p", op: { kind: "remove" } }).ok).toBe(false);
    expect(
      registry.register({ slot: "composer", owner: "default", op: { kind: "remove" } }).ok,
    ).toBe(false);
    expect(registry.register({ slot: "composer", owner: "p", op: { kind: "add" } }).ok).toBe(false);
    expect(
      registry.register({ slot: "tool.card.bash", owner: "p", op: { kind: "remove" } }).ok,
    ).toBe(true);
  });

  it("families fall back to the family default and an exact default wins", () => {
    const registry = setup();
    expect(registry.resolve("tool.card.read")).toHaveLength(1);
    const drawnText = (slot: string): string => {
      const draw = registry.resolve(slot)[0]?.render as unknown as () => {
        props: { children: string };
      };
      return draw().props.children;
    };
    expect(drawnText("tool.card.read")).toBe("read card");
    expect(drawnText("tool.card.bash")).toBe("generic card");
  });

  it("a mode's own default wins in that mode only; shared defaults serve both", () => {
    const registry = setup();
    registry.declare("composer", text("minimal composer"), "minimal");
    registry.declare("tool.card.", text("minimal card"), "minimal");
    const drawn = (slot: string, mode: "full" | "minimal"): string => {
      const draw = registry.resolve(slot, mode)[0]?.render as unknown as () => {
        props: { children: string };
      };
      return draw().props.children;
    };
    expect(drawn("composer", "full")).toBe("default composer");
    expect(drawn("composer", "minimal")).toBe("minimal composer");
    // The mode's family default wins there over a shared exact one.
    expect(drawn("tool.card.read", "minimal")).toBe("minimal card");
    expect(drawn("tool.card.read", "full")).toBe("read card");
    expect(drawn("sidebar.left", "minimal")).toBe("left default");
  });

  it("a contribution for one mode leaves the other mode's slot alone", () => {
    const registry = setup();
    const full = must(
      registry.register({
        slot: "composer",
        owner: "pack",
        op: { kind: "replace" },
        render: text("full"),
        mode: "full",
      }),
    );
    must(
      registry.register({
        slot: "composer",
        owner: "pack",
        op: { kind: "replace" },
        render: text("min"),
        mode: "minimal",
      }),
    );
    expect(names(registry, "composer")).toEqual(["pack:replace"]);
    expect(registry.resolve("composer", "minimal").map((i) => i.owner)).toEqual(["pack"]);
    full.dispose();
    // Disposing one mode's contribution keeps the other.
    expect(names(registry, "composer")).toEqual(["default:default"]);
    expect(registry.resolve("composer", "minimal").map((i) => i.owner)).toEqual(["pack"]);
  });

  it("ignores late callbacks and updates from removed or superseded contributors", () => {
    const registry = setup();
    const calls: string[] = [];
    const first = must(
      registry.register({
        slot: "composer",
        owner: "p",
        op: { kind: "replace" },
        render: text("one"),
      }),
    );
    const late = first.guard((value: string) => calls.push(value));
    late("while active");
    const second = must(
      registry.register({
        slot: "composer",
        owner: "p",
        op: { kind: "replace" },
        render: text("two"),
      }),
    );
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(first.active).toBe(false);
    late("after superseded");
    expect(first.update(text("stale"))).toBe(false);
    second.dispose();
    const guarded = second.guard((value: string) => calls.push(value));
    guarded("after removed");
    expect(second.update(text("stale"))).toBe(false);
    expect(calls).toEqual(["while active"]);
    expect(names(registry, "composer")).toEqual(["default:default"]);
  });

  it("removeOwner and restoreDefaultLayout drop contributions and notify subscribers", () => {
    const registry = setup();
    let notified = 0;
    registry.subscribe(() => notified++);
    registry.register({ slot: "composer", owner: "p", op: { kind: "remove" } });
    registry.register({ slot: "sidebar.left", owner: "q", op: { kind: "remove" } });
    expect(registry.removeOwner("p")).toBe(1);
    expect(names(registry, "composer")).toEqual(["default:default"]);
    expect(names(registry, "sidebar.left")).toEqual([]);
    registry.restoreDefaultLayout();
    expect(names(registry, "sidebar.left")).toEqual(["default:default"]);
    expect(notified).toBe(4);
    expect(registry.contributors("composer")).toEqual([]);
  });
});

describe("<Slot>", () => {
  it("shows the default, then a replacement live, then the default again", async () => {
    const registry = setup();
    const view = await render(
      <SlotsProvider value={registry}>
        <Slot id="composer" />
      </SlotsProvider>,
      { columns: 30, rows: 3 },
    );
    try {
      expect(view.frame()).toContain("default composer");
      const replacement = must(
        registry.register({
          slot: "composer",
          owner: "p",
          op: { kind: "replace" },
          render: text("custom"),
        }),
      );
      await view.findByText(/custom/u);
      expect(view.frame()).not.toContain("default composer");
      replacement.dispose();
      await view.findByText(/default composer/u);
    } finally {
      await view.unmount();
    }
  });
});
