import { createActionRegistry, renderElement, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { RadioGroup } from "../src/index.ts";
import { dispatchPair, projectUi, propArrayItem, requireRender } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

describe("@sytui/ui radio group", () => {
  it("keeps one selected value and pairs activation with navigation routes", async () => {
    const group = RadioGroup({
      id: "transport",
      label: "transport",
      orientation: "horizontal",
      columns: 80,
      selectedId: "ssh",
      items: [
        { id: "local", label: "local", value: "local" },
        { id: "ssh", label: "ssh", value: "ssh" },
        { id: "proxy", label: "proxy", value: "proxy", disabled: true },
      ],
    });

    expect(group).toMatchObject({
      props: {
        semantics: {
          role: "region",
          name: "transport",
          value: "ssh",
          relationships: [
            "transport:radio:key-local",
            "transport:radio:key-ssh",
            "transport:radio:key-proxy",
          ],
          state: { disabled: false },
        },
        style: { layout: { direction: "row" }, interaction: { disabled: false } },
      },
    });
    expect(group.children).toHaveLength(3);
    expect(group.children[1]).toMatchObject({
      props: {
        semantics: {
          role: "radio",
          name: "ssh",
          value: "ssh",
          state: { checked: true, selected: true, disabled: false },
        },
        bindings: [
          {
            commandId: "radio-group.select",
            keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
          { commandId: "selection.previous", keyboardRoutes: [{ keys: ["ArrowLeft"] }] },
          { commandId: "selection.next", keyboardRoutes: [{ keys: ["ArrowRight"] }] },
          { commandId: "selection.first", keyboardRoutes: [{ keys: ["Home"] }] },
          { commandId: "selection.last", keyboardRoutes: [{ keys: ["End"] }] },
        ],
      },
    });
    const disabledOption = requiredChild(group.children, 2);
    expect(disabledOption).toMatchObject({
      props: { semantics: { state: { checked: false, disabled: true } } },
    });
    expect(propArrayItem(disabledOption, "bindings", 0)).toMatchObject({
      commandId: "radio-group.select",
      disabled: true,
    });

    const registry = createActionRegistry();
    expect(registry.register("radio-group.select", () => undefined)).toMatchObject({ ok: true });
    await dispatchPair(
      registry,
      projectUi(group),
      "radio-group.select",
      "Enter",
      "activate",
      "primary",
    );
  });

  it("makes loading and invalid groups inert without hiding their semantic state", () => {
    const group = RadioGroup({
      id: "profile",
      label: "profile",
      selectedId: "safe",
      loading: true,
      error: "unable to load profiles",
      columns: 20,
      items: [
        { id: "safe", label: "safe mode", value: "safe" },
        { id: "fast", label: "fast mode", value: "fast" },
      ],
    });

    expect(group).toMatchObject({
      props: {
        semantics: {
          role: "region",
          name: "profile",
          value: "safe",
          description: "loading; error: unable to load profiles",
          state: { disabled: true },
        },
        style: {
          layout: { direction: "column" },
          interaction: { disabled: true, focusable: false },
        },
      },
    });
    for (const child of group.children.slice(0, 2)) {
      expect(child).toMatchObject({
        props: {
          semantics: { role: "radio", state: { disabled: true } },
        },
      });
      expect(propArrayItem(child, "bindings", 0)).toMatchObject({
        commandId: "radio-group.select",
        disabled: true,
      });
      expect(propArrayItem(child, "bindings", 1)).toMatchObject({
        commandId: "selection.previous",
        disabled: true,
      });
    }
    expect(group.children.at(-1)).toMatchObject({
      props: { text: "unable to load profiles" },
    });
  });

  it.each(VIEWPORTS)("keeps the group bounded at %i columns", (columns) => {
    const group = RadioGroup({
      id: `modes-${String(columns)}`,
      label: "deployment mode",
      columns,
      orientation: "horizontal",
      selectedId: "safe",
      items: [
        { id: "safe", label: "safe mode", value: "safe" },
        { id: "fast", label: "fast mode", value: "fast" },
        { id: "remote", label: "remote mode", value: "remote" },
      ],
    });
    const rendered = requireRender(
      renderElement(group, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 8 },
      }),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
    for (const placement of rendered.result.layout.placements) {
      const rect = clippedPlacementRect(placement);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(columns);
      expect(rect.y + rect.height).toBeLessThanOrEqual(8);
    }
    expect(group.props.style).toMatchObject({
      layout: { direction: expectedDirection(columns) },
    });
  });

  it("renders an explicit empty state when no options are available", () => {
    const group = RadioGroup({
      label: "profile",
      emptyLabel: "no profiles found",
      items: [],
    });

    expect(group).toMatchObject({
      children: [{ props: { text: "no profiles found" } }],
      props: {
        semantics: { value: "no profiles found", state: { disabled: true } },
      },
    });
    expect(group.props.bindings).toBeUndefined();
  });
});

function requiredChild(children: readonly UIElement[], index: number): UIElement {
  const child = children[index];
  if (child === undefined) throw new Error(`missing child ${String(index)}`);
  return child;
}

function clippedPlacementRect(placement: {
  readonly clippedRect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }> | null;
}): Readonly<{
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}> {
  return placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
}

function expectedDirection(columns: number): "column" | "row" {
  return columns < 40 ? "column" : "row";
}
