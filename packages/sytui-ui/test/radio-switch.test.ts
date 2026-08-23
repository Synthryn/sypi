import { createActionRegistry, renderElement, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { Radio } from "../src/controls.ts";
import { Switch } from "../src/index.ts";
import { dispatchPair, projectUi } from "./helpers.ts";

function controlText(element: UIElement): string {
  const text = element.children[0]?.props.text;
  if (typeof text !== "string") throw new Error("control text is not a string");
  return text;
}

function renderAtTwenty(element: UIElement): number {
  const result = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 20, rows: 4 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.cellFrame.cells.length;
}

describe("@sytui/ui radio and switch", () => {
  it("exposes a selected radio with equal keyboard and pointer activation", async () => {
    const radio = Radio({ id: "mode-fast", label: "Fast", selected: true });

    expect(radio).toMatchObject({
      props: {
        semantics: {
          role: "radio",
          name: "Fast",
          state: { checked: true, selected: true, disabled: false },
        },
        style: { interaction: { focusable: true, disabled: false } },
        bindings: [
          {
            commandId: "radio.select",
            keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      },
    });
    expect(radio.children[0]?.props).toMatchObject({ text: "(*) Fast" });

    const registry = createActionRegistry();
    expect(registry.register("radio.select", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(radio);
    expect(scene.nodes.find((node) => node.semantics?.name === "Fast")).toMatchObject({
      semantics: { role: "radio", state: { checked: true, disabled: false, selected: true } },
    });
    await dispatchPair(registry, scene, "radio.select", "Enter", "activate", "primary");
  });

  it("keeps a loading radio bounded and exposes its validation state", () => {
    const radio = Radio({
      id: "mode-safe",
      label: "safe\nmode",
      selected: true,
      loading: true,
      error: "unable to apply mode",
      columns: 20,
      bindings: [{ commandId: "mode.select" }],
    });

    expect(radio).toMatchObject({
      props: {
        label: "safe mode",
        semantics: {
          role: "radio",
          name: "safe mode",
          description: "loading; error: unable to apply mode",
          state: { checked: true, selected: true, disabled: true },
        },
        style: {
          layout: { direction: "row", width: { kind: "fraction", weight: 1 } },
          interaction: { focusable: true, disabled: true },
        },
        bindings: [{ commandId: "mode.select", disabled: true }],
      },
    });
    expect(controlText(radio).length).toBeLessThanOrEqual(20);
    expect(renderAtTwenty(radio)).toBe(20 * 4);
  });

  it("keeps a loading switch readable while making custom bindings inert", () => {
    const switchControl = Switch({
      id: "notifications",
      label: "Notifications",
      checked: true,
      loading: true,
      bindings: [
        {
          commandId: "notifications.toggle",
          keyboardRoutes: [{ keys: ["Control+N"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    expect(switchControl).toMatchObject({
      props: {
        semantics: {
          role: "switch",
          name: "Notifications",
          value: "loading",
          description: "loading",
          state: { checked: true, disabled: true },
        },
        style: { interaction: { focusable: true, disabled: true } },
        bindings: [{ commandId: "notifications.toggle", disabled: true }],
      },
    });
    expect(switchControl.children[0]?.props).toMatchObject({
      text: "[loading] Notifications",
    });
    const scene = projectUi(switchControl);
    expect(scene.nodes.find((node) => node.semantics?.name === "Notifications")).toMatchObject({
      semantics: { role: "switch", state: { checked: true, disabled: true } },
    });
  });

  it("clips switch validation text to the requested terminal width", () => {
    const switchControl = Switch({
      id: "updates",
      label: "live updates",
      checked: false,
      error: "the subscription could not be refreshed",
      columns: 20,
    });

    expect(switchControl).toMatchObject({
      props: {
        semantics: {
          role: "switch",
          name: "live updates",
          value: "off",
          description: "error: the subscription could not be refreshed",
          state: { checked: false, disabled: false },
        },
        style: {
          layout: { direction: "row", width: { kind: "fraction", weight: 1 } },
        },
      },
    });
    expect(controlText(switchControl).length).toBeLessThanOrEqual(20);
    expect(renderAtTwenty(switchControl)).toBe(20 * 4);
  });
});
