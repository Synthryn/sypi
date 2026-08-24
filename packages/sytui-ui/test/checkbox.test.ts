import { describe, expect, it } from "vitest";

import { cellWidth } from "@sytui/core";
import { createActionRegistry, renderElement } from "@sytui/jsx";
import { Checkbox } from "../src/checkbox.ts";
import { dispatchPair, nodeForCommand, projectUi, requireRender } from "./helpers.ts";

function requireText(value: unknown): string {
  expect(typeof value).toBe("string");
  return String(value);
}

describe("@sytui/ui checkbox", () => {
  it("renders checked state and pairs keyboard and pointer activation", async () => {
    const checkbox = Checkbox({ label: "Use cache", checked: true });

    expect(checkbox).toMatchObject({
      props: {
        semantics: {
          role: "checkbox",
          name: "Use cache",
          state: { checked: true, disabled: false },
        },
        style: { layout: { direction: "row" }, interaction: { disabled: false, focusable: true } },
        bindings: [
          {
            commandId: "checkbox.toggle",
            keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      },
    });
    expect(checkbox.children[0]?.props).toMatchObject({ text: "[x] Use cache" });

    const registry = createActionRegistry();
    expect(registry.register("checkbox.toggle", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(checkbox);
    expect(scene.nodes.find((node) => node.semantics?.name === "Use cache")).toMatchObject({
      semantics: { role: "checkbox", state: { checked: true, disabled: false } },
    });
    await dispatchPair(registry, scene, "checkbox.toggle", "Enter", "activate", "primary");
  });

  it("makes disabled and loading states inert while retaining error semantics", async () => {
    const bindings = [
      {
        commandId: "settings.toggle",
        keyboardRoutes: [{ keys: ["Control+T"] }],
        pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
      },
    ];
    const checkbox = Checkbox({
      id: "settings",
      label: "Settings",
      loading: true,
      error: "unable to load",
      bindings,
    });

    expect(checkbox).toMatchObject({
      props: {
        semantics: {
          state: { checked: false, disabled: true },
          description: "loading; error: unable to load",
        },
        style: { interaction: { disabled: true, focusable: true } },
        bindings: [{ commandId: "settings.toggle", disabled: true }],
      },
    });
    expect(checkbox.children[0]?.props).toMatchObject({ text: "[~] Settings loading" });
    expect(JSON.stringify(checkbox)).not.toContain("\u001b[");

    const registry = createActionRegistry();
    expect(registry.register("settings.toggle", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(checkbox);
    expect(scene.nodes.find((node) => node.semantics?.name === "Settings")).toMatchObject({
      semantics: { role: "checkbox", state: { checked: false, disabled: true } },
    });
    const result = await registry.dispatch(scene, nodeForCommand(scene, "settings.toggle").id, {
      kind: "keyboard",
      key: "Control+T",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "action-not-found" } });
  });

  it.each([1, 8, 20, 80])("stays bounded at %i columns", (columns) => {
    const rendered = requireRender(
      renderElement(
        Checkbox({
          label: "A very long checkbox label that must remain safe",
          error: "a long error message",
          columns,
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 2 },
        },
      ),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 2);
    expect(JSON.stringify(rendered.cellFrame)).not.toContain("\u001b[");
  });

  it.each(["界", "a\u0301", "👩‍💻", "क्ष", "กำ"])("keeps %s atomic in the text fallback", (sample) => {
    for (let columns = 1; columns <= 20; columns += 1) {
      const checkbox = Checkbox({ label: `${sample} long label`, columns });
      const text = requireText(checkbox.children[0]?.props.text);
      expect(cellWidth(text)).toBeLessThanOrEqual(columns);
    }
  });
});
