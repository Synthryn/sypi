import { describe, expect, it } from "vitest";

import type { SceneNode } from "@sytui/spec";

import { FocusManager, HitTester } from "../src/index.ts";
import { type LayoutResult } from "../src/layout.ts";
import { buildInteractionArtifacts } from "../src/render-interaction.ts";

const style: SceneNode["style"] = {
  interaction: { disabled: false, focusable: true, pointerEvents: "auto" },
  layout: {
    direction: "column",
    gap: 0,
    height: { kind: "cells", value: 1 },
    overflow: "clip",
    padding: 0,
    width: { kind: "cells", value: 8 },
  },
  paint: { background: "default", emphasis: [], foreground: "default" },
};

function node(id: string): SceneNode {
  return {
    bindings: [],
    children: [],
    id,
    kind: "View",
    portalTarget: null,
    props: { kind: "view", label: id },
    semantics: null,
    style,
  };
}

function backdropNode(id: string): SceneNode {
  return {
    ...node(id),
    style: { ...style, interaction: { ...style.interaction, focusable: false } },
  };
}

function modalNode(id: string, children: readonly string[]): SceneNode {
  return {
    ...backdropNode(id),
    children,
    kind: "Overlay",
    props: { kind: "overlay", layer: "modal" },
  };
}

const layout: LayoutResult = {
  activeConditions: [],
  canonicalJson: "{}",
  diagnostics: [],
  placements: [
    {
      clippedRect: { height: 1, width: 8, x: 0, y: 0 },
      contentRect: { height: 1, width: 8, x: 0, y: 0 },
      id: "1",
      isOverlay: false,
      ownerId: null,
      rect: { height: 1, width: 8, x: 0, y: 0 },
      sourceOrder: 0,
      visible: true,
      zIndex: 0,
    },
    {
      clippedRect: { height: 1, width: 8, x: 0, y: 0 },
      contentRect: { height: 1, width: 8, x: 0, y: 0 },
      id: "2",
      isOverlay: true,
      ownerId: null,
      rect: { height: 1, width: 8, x: 0, y: 0 },
      sourceOrder: 1,
      visible: true,
      zIndex: 1,
    },
  ],
  semanticHash: "test",
  viewport: { columns: 20, rows: 4 },
};

describe("render interaction focus scopes", () => {
  it("keeps modal focusables out of the background scope", () => {
    const nodes = new Map<string, SceneNode>([
      ["1", node("1")],
      ["2", node("2")],
    ]);
    const artifacts = buildInteractionArtifacts(
      layout,
      nodes,
      new Map([
        ["1", "content" as const],
        ["2", "modal" as const],
      ]),
      new Map([
        ["1", null],
        ["2", null],
      ]),
    );

    expect(artifacts.focusOrder).toEqual([1n, 2n]);
    expect(artifacts.focusScopes).toEqual([
      { id: "root", nodeIds: [1n] },
      { id: "modal", modal: true, nodeIds: [2n], parentId: "root" },
    ]);

    const focus = new FocusManager();
    expect(focus.replaceScopes(artifacts.focusScopes)).toEqual({ ok: true, value: true });
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("modal")).toEqual({ ok: true, value: 1n });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.focus(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid" },
    });
    expect(focus.popModal()).toEqual({ ok: true, value: 1n });
  });

  it("prefers an active modal owner when a legacy scope duplicates its node", () => {
    const focus = new FocusManager();
    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n, 2n] },
        { id: "dialog", modal: true, nodeIds: [2n], parentId: "root" },
      ]),
    ).toEqual({ ok: true, value: true });
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("dialog")).toEqual({ ok: true, value: 1n });
    expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
    expect(focus.focus(1n)).toMatchObject({
      ok: false,
      error: { code: "interaction-focus-invalid" },
    });
    expect(focus.popModal()).toEqual({ ok: true, value: 1n });
  });

  it("derives stable nested modal scopes with parent, invoker, and inert state", () => {
    const placements = [
      layout.placements[0],
      ...["2", "4", "6", "7", "3", "5"].map((id, sourceOrder) => ({
        clippedRect: { height: 1, width: 8, x: 0, y: 0 },
        contentRect: { height: 1, width: 8, x: 0, y: 0 },
        id,
        isOverlay: true,
        ownerId: null,
        rect: { height: 1, width: 8, x: 0, y: 0 },
        sourceOrder: sourceOrder + 1,
        visible: true,
        zIndex: sourceOrder + 1,
      })),
    ];
    const nodes = new Map<string, SceneNode>([
      ["1", { ...node("1"), children: ["2", "3"] }],
      ["2", modalNode("2", ["4", "6"])],
      ["4", node("4")],
      ["6", modalNode("6", ["7"])],
      ["7", node("7")],
      ["3", modalNode("3", ["5"])],
      ["5", node("5")],
    ]);
    const artifacts = buildInteractionArtifacts(
      { ...layout, placements },
      nodes,
      new Map([
        ["1", "content" as const],
        ["2", "modal" as const],
        ["4", "modal" as const],
        ["6", "modal" as const],
        ["7", "modal" as const],
        ["3", "modal" as const],
        ["5", "modal" as const],
      ]),
      new Map([...nodes.keys()].map((id) => [id, null] as const)),
    );

    expect(artifacts.focusOrder).toEqual([1n, 4n, 7n, 5n]);
    expect(artifacts.focusScopes).toEqual([
      { id: "root", nodeIds: [1n], inert: true },
      {
        id: "modal:2",
        inert: true,
        invokerId: 1n,
        modal: true,
        nodeIds: [4n],
        parentId: "root",
      },
      {
        id: "modal:6",
        inert: true,
        invokerId: 4n,
        modal: true,
        nodeIds: [7n],
        parentId: "modal:2",
      },
      {
        id: "modal:3",
        inert: false,
        invokerId: 1n,
        modal: true,
        nodeIds: [5n],
        parentId: "root",
      },
    ]);

    const focus = new FocusManager();
    expect(focus.replaceScopes(artifacts.focusScopes)).toEqual({ ok: true, value: true });
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("modal:2")).toEqual({ ok: true, value: 1n });
    expect(focus.pushModal("modal:6")).toEqual({ ok: true, value: 4n });
    expect(focus.pushModal("modal:3")).toEqual({ ok: true, value: 1n });
    expect(focus.state.modalScopeIds).toEqual(["modal:2", "modal:6", "modal:3"]);
    expect(focus.allowsNode(5n)).toBe(true);
    expect(focus.allowsNode(7n)).toBe(false);
    expect(focus.allowsNode(1n)).toBe(false);
  });

  it("rejects a modal invoker that is not admitted by its parent scope", () => {
    const focus = new FocusManager();
    expect(
      focus.replaceScopes([
        { id: "root", nodeIds: [1n] },
        { id: "dialog", invokerId: 99n, modal: true, nodeIds: [2n], parentId: "root" },
      ]),
    ).toMatchObject({
      error: { code: "interaction-focus-invalid" },
      ok: false,
    });
  });

  it("publishes a modal backdrop hit region to block the background", () => {
    const nodes = new Map<string, SceneNode>([
      ["1", node("1")],
      ["2", backdropNode("2")],
      ["3", node("3")],
    ]);
    const artifacts = buildInteractionArtifacts(
      {
        ...layout,
        placements: [
          ...layout.placements,
          {
            clippedRect: { height: 1, width: 8, x: 0, y: 0 },
            contentRect: { height: 1, width: 8, x: 0, y: 0 },
            id: "3",
            isOverlay: false,
            ownerId: "2",
            rect: { height: 1, width: 8, x: 0, y: 0 },
            sourceOrder: 2,
            visible: true,
            zIndex: 2,
          },
        ],
      },
      nodes,
      new Map([
        ["1", "content" as const],
        ["2", "modal" as const],
        ["3", "modal" as const],
      ]),
      new Map([
        ["1", null],
        ["2", null],
        ["3", null],
      ]),
    );

    expect(artifacts.focusScopes).toEqual([
      { id: "root", nodeIds: [1n] },
      { id: "modal", modal: true, nodeIds: [3n], parentId: "root" },
    ]);
    expect(artifacts.hitRegions).toContainEqual(
      expect.objectContaining({ ownerId: 2n, pointerEvents: "auto", targetId: 2n }),
    );
  });

  it("keeps a scroll area's own hit box fixed while descendants scroll", () => {
    const scrollArea: SceneNode = {
      ...node("8"),
      props: { kind: "scroll-area", offsetColumn: 8, offsetRow: 0 },
    };
    const artifacts = buildInteractionArtifacts(
      {
        ...layout,
        placements: [
          {
            ...layout.placements[0],
            id: "8",
            rect: { height: 1, width: 8, x: 0, y: 0 },
            clippedRect: { height: 1, width: 8, x: 0, y: 0 },
          },
        ],
      },
      new Map([["8", scrollArea]]),
      new Map([["8", "content" as const]]),
      new Map([["8", "8"]]),
    );
    const hitTester = new HitTester();
    expect(hitTester.replace(artifacts.hitRegions)).toEqual({ ok: true, value: true });
    expect(hitTester.hitTest(0, 0)).toMatchObject({
      ok: true,
      value: { ownerId: 8n, targetId: 8n },
    });
  });

  it("fails closed when a render hit owner is not target ancestry", () => {
    const parent = { ...node("1"), children: ["2"] };
    const nodes = new Map<string, SceneNode>([
      ["1", parent],
      ["2", node("2")],
    ]);

    expect(() =>
      buildInteractionArtifacts(
        layout,
        nodes,
        new Map([
          ["1", "content" as const],
          ["2", "content" as const],
        ]),
        new Map([
          ["1", "2"],
          ["2", null],
        ]),
      ),
    ).toThrow("hit owner 2 is not an ancestor of target 1");
  });
});
