import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  createRegistry,
  type MenuEntry,
  type MenuServices,
} from "../../../../../apps/sypi/src/features/context-menu/registry.ts";

const services = (hiddenItems = ""): MenuServices => ({
  config: testConfig({ contextMenu: { hiddenItems } }),
  copy: () => undefined,
});

const entry = (id: string, target: string, over: Partial<MenuEntry<string>> = {}) => ({
  id,
  target,
  label: () => id,
  run: () => undefined,
  ...over,
});

describe("the context menu registry", () => {
  it("lists the items of a target by order, then id, and groups them by target", () => {
    const registry = createRegistry();
    registry.register(entry("b.second", "b"));
    registry.register(entry("a.late", "a", { order: 5 }));
    registry.register(entry("a.early", "a", { order: 1 }));
    registry.register(entry("a.tie", "a", { order: 1 }));
    const items = registry.resolve(
      [
        { kind: "a", payload: "x" },
        { kind: "b", payload: "y" },
      ],
      services(),
    );
    expect(items.map((item) => item.id)).toEqual(["a.early", "a.tie", "a.late", "b.second"]);
    expect(new Set(items.map((item) => item.group)).size).toBe(2);
  });

  it("leaves out hidden ids, empty labels and items whose condition fails", () => {
    const registry = createRegistry();
    registry.register(entry("m.keep", "m"));
    registry.register(entry("m.hidden", "m"));
    registry.register(entry("m.blank", "m", { label: () => "" }));
    registry.register(entry("m.when", "m", { when: (target) => target.payload === "yes" }));
    const ids = (payload: string, hidden: string) =>
      registry.resolve([{ kind: "m", payload }], services(hidden)).map((item) => item.id);
    expect(ids("no", " m.hidden , ")).toEqual(["m.keep"]);
    expect(ids("yes", "m.hidden")).toEqual(["m.keep", "m.when"]);
  });

  it("expands a target with what is derived from it, once each, without looping", () => {
    const registry = createRegistry();
    registry.derive("card", (target: { payload: string }) => [
      { kind: "message", payload: target.payload },
      { kind: "path", payload: "a.ts" },
    ]);
    registry.derive("message", (target: { payload: string }) => [
      { kind: "path", payload: "a.ts" },
      { kind: "card", payload: target.payload },
    ]);
    const chain = registry.expand({ kind: "card", payload: "c1" });
    expect(chain.map((target) => target.kind)).toEqual(["card", "message", "path"]);
  });

  it("refuses a second item with the same id and forgets a removed one", () => {
    const registry = createRegistry();
    const remove = registry.register(entry("x.one", "x"));
    expect(() => registry.register(entry("x.one", "x"))).toThrow(/already registered/u);
    remove();
    expect(registry.resolve([{ kind: "x", payload: "" }], services())).toEqual([]);
    registry.register(entry("x.one", "x"));
  });

  it("runs the chosen item with its own target", () => {
    const registry = createRegistry();
    const seen: string[] = [];
    registry.register(entry("t.go", "t", { run: (target) => void seen.push(target.payload) }));
    const [item] = registry.resolve([{ kind: "t", payload: "p1" }], services());
    void item?.run();
    expect(seen).toEqual(["p1"]);
  });
});
