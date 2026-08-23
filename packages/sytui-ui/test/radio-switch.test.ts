import { createActionRegistry } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { Radio } from "../src/controls.ts";
import { Switch } from "../src/index.ts";
import { dispatchPair, projectUi } from "./helpers.ts";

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
});
