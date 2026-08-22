import { describe, expect, it } from "vitest";

import {
  EmptyState,
  FailureState,
  KeyboardLegend,
  LoadingState,
  Stack,
  type UIElement,
} from "../src/index.ts";
import { renderElement } from "@sytui/jsx";

function requireRender<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (!result.ok || result.value === undefined) throw new Error("render failed");
  return result.value;
}

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function semanticValue(state: UIElement): string {
  const semantics = state.props.semantics;
  if (!isRecord(semantics)) throw new Error("missing status semantics");
  const value = semantics.value;
  if (typeof value !== "string") throw new Error("missing status value");
  return value;
}

function renderState(state: UIElement, columns: number) {
  return requireRender(
    renderElement(
      Stack({
        style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
        children: state,
      }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 4 },
      },
    ),
  );
}

describe("@sytui/ui lifecycle states", () => {
  it.each([20, 40, 80, 120])("keeps %i-column state messages visible", (columns) => {
    const states = [
      EmptyState({ message: "no results" }),
      LoadingState({ message: "loading results..." }),
      FailureState({ message: "results unavailable", description: "retry the request" }),
    ];
    for (const state of states) {
      const rendered = renderState(state, columns);
      const node = required(
        rendered.scene.nodes.find((candidate) => candidate.semantics?.role === "status"),
        `missing status at ${columns}`,
      );
      const placement = rendered.result.layout.placements.find(
        (candidate) => candidate.id === node.id,
      );
      expect(placement).toMatchObject({ visible: true, rect: { width: columns } });
      expect(rendered.cellFrame.spans.map((span) => span.text).join("")).not.toBe("");
    }
  });

  it("keeps loading and failure announcements distinct", () => {
    expect(EmptyState({ message: "no jobs" }).props).toMatchObject({
      semantics: { role: "status", value: "no jobs" },
    });
    expect(LoadingState({ message: "loading" }).props).toMatchObject({
      semantics: {
        role: "status",
        live: "polite",
        name: "loading state",
        value: "loading",
      },
    });
    expect(
      FailureState({ message: "jobs unavailable", description: "retry the request" }).props,
    ).toMatchObject({
      semantics: {
        role: "status",
        live: "assertive",
        name: "failure state",
        value: "jobs unavailable",
        description: "retry the request",
      },
    });
  });

  it("bounds status values without dropping the recovery description", () => {
    const state = FailureState({
      message: `${"m".repeat(65_535)}😀`,
      description: "retry the request",
    });
    expect(state.props).toMatchObject({
      semantics: { description: "retry the request" },
    });
    const value = semanticValue(state);
    expect(value).toHaveLength(65_535);
    expect(value.endsWith("\ud83d")).toBe(false);
  });
});

describe("@sytui/ui keyboard legend", () => {
  const items = [
    { keys: ["Enter"], label: "open" },
    { keys: ["Escape"], label: "close" },
  ] as const;

  it("renders a complete legend and expands from a controlled focus signal", () => {
    const collapsed = KeyboardLegend({ items, expanded: false });
    const focused = KeyboardLegend({ items, focused: true });

    expect(collapsed.props).toMatchObject({
      semantics: { role: "list", value: "2 shortcuts", state: { expanded: false } },
      style: { layout: { direction: "row", overflow: "scroll" } },
    });
    expect(focused.props).toMatchObject({
      semantics: { state: { expanded: true } },
      style: { layout: { direction: "column" } },
    });
    expect(focused.children).toHaveLength(2);
    expect(focused.children[0]?.props).toMatchObject({
      semantics: { role: "listitem", name: "open", value: "Enter" },
    });
    expect(focused.children[0]?.children[0]?.props).toMatchObject({ text: "Enter  open" });
  });

  it("shows an explicit empty legend", () => {
    expect(
      KeyboardLegend({ items: [], emptyLabel: "no key bindings" }).children[0]?.props,
    ).toMatchObject({
      text: "no key bindings",
    });
  });
});
