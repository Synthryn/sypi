import { describe, expect, it } from "vitest";

import { createActionRegistry, Input, Text } from "../src/index.ts";
import { Form, FormField } from "../src/forms.ts";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import { childAt, dispatchPair, nodeForCommand, projectUi, requireRender } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

function renderAt(element: UIElement, columns: number): RenderedElement {
  return requireRender(
    renderElement(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows: 16 },
    }),
  );
}

function clippedRect(placement: RenderedElement["result"]["layout"]["placements"][number]) {
  return placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
}

describe("@sytui/ui forms", () => {
  it("keeps labels, help, errors, and disabled state semantic", () => {
    const field = FormField({
      label: "Email",
      description: "Use your work address",
      error: "Enter a valid address",
      invalid: true,
      disabled: true,
      children: Input({ label: "Email", disabled: true }),
    });

    expect(field.props).toMatchObject({
      label: "Email",
      semantics: {
        role: "region",
        name: "Email",
        description: "Use your work address; error: Enter a valid address",
        state: { disabled: true },
      },
      style: {
        interaction: { disabled: true, focusable: false },
      },
    });
    expect(childAt(field, 0).props).toMatchObject({ text: "Email" });
    expect(childAt(field, 1).props).toMatchObject({ text: "Use your work address" });
    expect(childAt(field, 3).props).toMatchObject({
      text: "Enter a valid address",
      semantics: {
        role: "status",
        name: "Email error",
        value: "Enter a valid address",
        live: "assertive",
      },
    });
  });

  it("provides equal keyboard and pointer submit routes", async () => {
    const form = Form({
      label: "Profile",
      submitLabel: "Save profile",
      submitCommandId: "profile.save",
      children: FormField({ label: "Name", children: Input({ label: "Name" }) }),
    });
    const submit = form.children.find((child) => child.props.bindings !== undefined);
    expect(form.props).toMatchObject({ semantics: { role: "form", name: "Profile" } });
    expect(submit?.props).toMatchObject({
      semantics: { role: "button", name: "Save profile" },
      bindings: [
        {
          commandId: "profile.save",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    const scene = projectUi(form);
    const registry = createActionRegistry();
    expect(registry.register("profile.save", () => undefined)).toMatchObject({ ok: true });
    await dispatchPair(registry, scene, "profile.save", "Enter", "activate", "primary");
    expect(nodeForCommand(scene, "profile.save").semantics).toMatchObject({
      role: "button",
      name: "Save profile",
    });
  });

  it("fails closed for disabled submit and supports caller-owned custom submit content", () => {
    const disabled = Form({
      disabled: true,
      submitCommandId: "settings.save",
      children: Text({ text: "settings" }),
    });
    expect(disabled.children.at(-1)?.props).toMatchObject({
      style: { interaction: { disabled: true } },
      bindings: [{ commandId: "settings.save", disabled: true }],
    });

    const custom = Form({
      submit: Text({ text: "custom action" }),
      children: Text({ text: "content" }),
    });
    expect(custom.children.at(-1)?.props).toMatchObject({ text: "custom action" });
  });

  it.each(VIEWPORTS)("keeps form layout bounded at %i columns", (columns) => {
    const form = Form({
      label: "Account settings",
      description: "Update your account",
      children: [
        FormField({ label: "Name", children: Input({ label: "Name", value: "a long value" }) }),
        FormField({
          label: "Description",
          children: Input({ label: "Description", value: "another long value" }),
        }),
      ],
    });
    const rendered = renderAt(form, columns);
    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.rows).toBe(16);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 16);
    for (const placement of rendered.result.layout.placements) {
      const rect = clippedRect(placement);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(columns);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.y + rect.height).toBeLessThanOrEqual(16);
    }
  });
});
