import { describe, expect, it } from "vitest";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";

const refuse = () => ({ ok: false, reason: "not yet" }) as const;

describe("action registry provide", () => {
  it("gives a declared action its handler and keeps its keys, and undo restores the declaration", async () => {
    const actions = createActionRegistry();
    actions.register({ id: "tail", title: "Jump", keys: ["end"], run: refuse });
    let jumped = 0;
    const undo = actions.provide({ id: "tail", title: "ignored", run: () => void (jumped += 1) });
    expect(await actions.run("tail")).toEqual({ ok: true });
    expect(jumped).toBe(1);
    expect(actions.get("tail")?.keys).toEqual(["end"]);
    undo();
    expect(await actions.run("tail")).toEqual({ ok: false, reason: "not yet" });
  });

  it("registers an action nobody declared, and undo removes it", () => {
    const actions = createActionRegistry();
    const undo = actions.provide({ id: "fresh", title: "Fresh", run: () => undefined });
    expect(actions.get("fresh")?.title).toBe("Fresh");
    undo();
    expect(actions.get("fresh")).toBeUndefined();
  });
});
