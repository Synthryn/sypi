import { describe, expect, it } from "vitest";

import { ControllerSet, TabsController, TextInputController } from "@sytui/controllers";
import type { UIElement } from "../src/public-types.ts";
import { createAppSource, createControllerSource } from "../src/index.ts";

function element(text: string): UIElement {
  return Object.freeze({
    kind: "text" as const,
    key: null,
    props: Object.freeze({ text }),
    children: Object.freeze([]),
  });
}

async function flushNotifications(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

describe("createControllerSource", () => {
  it("coalesces direct controller and source changes into one invalidation", async () => {
    const input = new TextInputController({ value: "" });
    const tabs = new TabsController({
      items: [
        { id: "home", label: "Home" },
        { id: "jobs", label: "Jobs" },
      ],
    });
    const source = createAppSource({
      initialState: 0,
      render: (state) => element(String(state)),
    });
    const connected = createControllerSource({
      source,
      controllers: { input, tabs },
    });
    const invalidations: number[] = [];
    connected.subscribe(() => invalidations.push(connected.getSnapshot()));

    source.setState(1);
    expect(input.dispatch({ kind: "command", commandId: "input.insert", text: "a" })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(tabs.dispatch({ kind: "keyboard", key: "ArrowRight" })).toMatchObject({ ok: true });
    expect(invalidations).toEqual([]);

    await flushNotifications();
    expect(invalidations).toEqual([1]);
    expect(connected.render(connected.getSnapshot())).toEqual(element("1"));

    connected.dispose();
    expect(input.dispatch({ kind: "command", commandId: "input.insert", text: "b" })).toMatchObject(
      {
        ok: true,
      },
    );
    await flushNotifications();
    expect(invalidations).toEqual([1]);
  });

  it("observes a ControllerSet without taking ownership of its controllers", async () => {
    const input = new TextInputController({ value: "" });
    const set = new ControllerSet({ input });
    const source = createAppSource({
      initialState: null,
      render: () => element("connected"),
    });
    const connected = createControllerSource({ source, controllers: set });
    let invalidations = 0;
    connected.subscribe(() => {
      invalidations += 1;
    });

    expect(
      set.dispatch("input", { kind: "command", commandId: "input.insert", text: "a" }),
    ).toMatchObject({
      ok: true,
    });
    await flushNotifications();
    expect(invalidations).toBe(1);

    connected.dispose();
    expect(
      set.dispatch("input", { kind: "command", commandId: "input.insert", text: "b" }),
    ).toMatchObject({
      ok: true,
    });
    await flushNotifications();
    expect(invalidations).toBe(1);

    set.dispose();
  });
});
