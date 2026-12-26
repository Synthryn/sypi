import { describe, expect, it } from "vitest";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";

const refuse = () => ({ ok: false, reason: "not yet" }) as const;

describe("action registry provide", () => {
  it("gives a declared action its handler and keeps its keys, and undo restores the declaration", async () => {
    const actions = createActionRegistry();
    actions.register({ id: "tail", title: "Jump", keys: ["end"], run: refuse });
    let jumped = 0;
    const undo = actions.provide({ id: "tail", run: () => void (jumped += 1) });
    expect(await actions.run("tail")).toEqual({ ok: true });
    expect(jumped).toBe(1);
    expect(actions.get("tail")?.keys).toEqual(["end"]);
    expect(actions.get("tail")?.title).toBe("Jump");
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

  it("refuses an untitled action nobody declared, and registers nothing", () => {
    const actions = createActionRegistry();
    expect(() => actions.provide({ id: "ghost", run: () => undefined })).toThrow(
      "action not declared: ghost",
    );
    expect(actions.get("ghost")).toBeUndefined();
  });
});

describe("action registry title", () => {
  it("names an action as the user renamed it, in its refusals too, else by its own title", async () => {
    const renamed: Record<string, string> = { "run.stop": "Halt" };
    const actions = createActionRegistry(
      () => ({}),
      (id) => renamed[id],
    );
    actions.register({ id: "run.stop", title: "Stop", when: () => false, run: () => undefined });
    actions.register({ id: "run.go", title: "Go", applies: () => false, run: () => undefined });
    expect(actions.title({ id: "run.stop", title: "Stop" })).toBe("Halt");
    expect(await actions.run("run.stop")).toEqual({
      ok: false,
      reason: "Halt is not available now",
    });
    expect(actions.inapplicable({ id: "run.go", title: "Go", applies: () => false })).toBe(
      "Go does not apply now",
    );
    renamed["run.go"] = "Begin";
    expect(actions.title({ id: "run.go", title: "Go" })).toBe("Begin");
    expect(actions.inapplicable({ id: "run.go", title: "Go", applies: () => false })).toBe(
      "Begin does not apply now",
    );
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

describe("an action that fails", () => {
  it.each([
    [
      "throws",
      () => {
        throw new Error("disk is full");
      },
    ],
    ["rejects", () => Promise.reject(new Error("disk is full"))],
  ])("%s: the result names the reason and a toast shows it", async (_how, run) => {
    const shown: unknown[] = [];
    const actions = createActionRegistry();
    actions.register({ id: "save", title: "Save", run });
    actions.register({
      id: "toast.show",
      title: "Toast",
      run: (argument) => void shown.push(JSON.parse(argument ?? "")),
    });
    expect(await actions.run("save")).toEqual({ ok: false, reason: "Save failed: disk is full" });
    expect(shown).toEqual([{ text: "Save failed: disk is full", tone: "danger" }]);
  });
});
