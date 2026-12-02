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

describe("action registry rekey", () => {
  it("replaces the chords of a registered action, keeps its handler, and skips unknown ids", async () => {
    const actions = createActionRegistry();
    let ran = 0;
    actions.register({ id: "theme", title: "Theme", keys: ["ctrl+t"], run: () => void (ran += 1) });
    actions.rekey(
      new Map([
        ["theme", ["alt+j"]],
        ["missing", ["f1"]],
      ]),
    );
    expect(actions.get("theme")?.keys).toEqual(["alt+j"]);
    expect(actions.get("missing")).toBeUndefined();
    await actions.run("theme");
    expect(ran).toBe(1);
  });
});

describe("action registry inapplicable", () => {
  it("names why an action means nothing now, and says nothing once it does (keys still run it)", async () => {
    let running = false;
    const actions = createActionRegistry(() => ({ running }));
    const stop = {
      id: "run.stop",
      title: "Stop",
      applies: (context: { running?: boolean }) => context.running === true,
      notApplicable: "Nothing is running",
      run: () => undefined,
    };
    actions.register(stop);
    expect(actions.inapplicable(stop)).toBe("Nothing is running");
    expect(await actions.run("run.stop")).toEqual({ ok: true });
    running = true;
    expect(actions.inapplicable(stop)).toBeUndefined();
    expect(actions.inapplicable({ id: "plain", title: "Plain" })).toBeUndefined();
  });
});
