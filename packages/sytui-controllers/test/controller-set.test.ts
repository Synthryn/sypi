import { describe, expect, it } from "vitest";

import { ControllerSet, TextInputController, TabsController } from "../src/index.ts";

describe("ControllerSet", () => {
  it("fans out named snapshots and dispatches without manual subscriptions", () => {
    const input = new TextInputController({ value: "" });
    const tabs = new TabsController({
      items: [
        { id: "home", label: "Home" },
        { id: "jobs", label: "Jobs" },
      ],
    });
    const set = new ControllerSet({ input, tabs });
    const events: string[] = [];
    const unsubscribe = set.subscribe((name, snapshot) =>
      events.push(`${name}:${String(snapshot.revision)}`),
    );

    expect(
      set.dispatch("input", { kind: "command", commandId: "input.insert", text: "a" }),
    ).toMatchObject({ ok: true });
    expect(set.dispatch("tabs", { kind: "keyboard", key: "ArrowRight" })).toMatchObject({
      ok: true,
    });
    expect(events).toEqual(["input:1", "tabs:1"]);
    expect(set.snapshot("input").value).toBe("a");
    unsubscribe();
    expect(set.dispose()).toMatchObject({ ok: true });
    expect(set.dispose()).toMatchObject({ ok: true });
  });

  it("returns a bounded error for unknown names and does not dispose borrowed controllers twice", () => {
    const input = new TextInputController({ value: "" });
    const set = new ControllerSet({ input });
    expect(set.dispatch("missing", { kind: "keyboard", key: "Enter" })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input", redacted: true },
    });
    expect(set.dispose()).toMatchObject({ ok: true });
    expect(input.dispose()).toMatchObject({ ok: true });
  });
});
