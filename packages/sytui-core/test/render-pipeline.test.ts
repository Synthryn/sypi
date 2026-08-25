import { describe, expect, it } from "vitest";

import {
  EventDispatcher,
  HitTester,
  PointerRouter,
  renderScene,
  type SceneRenderOptions,
  type SceneRenderResult,
} from "../src/index.ts";
import { SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";

const baseLayout = {
  direction: "column" as const,
  gap: 0,
  height: { kind: "fraction" as const, weight: 1 },
  overflow: "clip" as const,
  padding: 0,
  width: { kind: "fraction" as const, weight: 1 },
};

const basePaint = {
  background: "default",
  emphasis: [] as const,
  foreground: "default",
};

const baseInteraction = {
  disabled: false,
  focusable: false,
  pointerEvents: "auto" as const,
};

const scene: SceneSnapshot = {
  baseRevision: null,
  nodes: [
    {
      bindings: [],
      children: ["11", "12"],
      id: "10",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: null },
      semantics: null,
      style: {
        interaction: baseInteraction,
        layout: { ...baseLayout, direction: "row" },
        paint: basePaint,
      },
    },
    {
      bindings: [],
      children: [],
      id: "11",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: "Side" },
      semantics: {
        description: null,
        live: "off",
        name: "Sidebar",
        relationships: [],
        role: "region",
        sensitive: false,
        state: { checked: null, disabled: false, expanded: null, selected: false },
        value: null,
      },
      style: {
        interaction: baseInteraction,
        layout: {
          ...baseLayout,
          height: { kind: "fraction", weight: 1 },
          width: { kind: "cells", value: 8 },
        },
        paint: basePaint,
      },
    },
    {
      bindings: [],
      children: ["13"],
      id: "12",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: null },
      semantics: null,
      style: {
        interaction: baseInteraction,
        layout: baseLayout,
        paint: basePaint,
      },
    },
    {
      bindings: [],
      children: [],
      id: "13",
      kind: "Text",
      portalTarget: null,
      props: { kind: "text", selectable: true, text: "content 界" },
      semantics: {
        description: null,
        live: "off",
        name: "Content",
        relationships: [],
        role: "status",
        sensitive: false,
        state: { checked: null, disabled: false, expanded: null, selected: false },
        value: null,
      },
      style: {
        interaction: baseInteraction,
        layout: { ...baseLayout, height: { kind: "auto" } },
        paint: { ...basePaint, emphasis: ["bold"], foreground: "cyan" },
      },
    },
  ],
  revision: "2",
  roots: [{ nodeId: "10", surfaceId: "1" }],
  sessionGeneration: "1",
  spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
  surfaces: [{ columns: 120, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 40 }],
};

function requireResult(result: ReturnType<typeof renderScene>): SceneRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function requirePlacement(
  result: SceneRenderResult,
  id: string,
): SceneRenderResult["layout"]["placements"][number] {
  const placement = result.layout.placements.find((entry) => entry.id === id);
  if (placement === undefined) throw new Error(`missing placement: ${id}`);
  return placement;
}

function withSidebarPercent(basisPoints: number): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.id === "11"
        ? {
            ...node,
            style: {
              ...node.style,
              layout: { ...node.style.layout, width: { basisPoints, kind: "percent" } },
            },
          }
        : node,
    ),
  };
}

function withLongText(): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.id === "13"
        ? { ...node, props: { kind: "text", selectable: true, text: "0123456789".repeat(8) } }
        : node,
    ),
  };
}

function withResponsiveText(): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.id === "13"
        ? { ...node, props: { kind: "text", selectable: true, text: "\tone three" } }
        : node,
    ),
  };
}

function withInput(value: string, width?: number): SceneSnapshot {
  const root = scene.nodes[0];
  if (root === undefined) throw new Error("input scene root is missing");
  return {
    ...scene,
    nodes: [
      {
        ...root,
        children: ["14"],
        style: { ...root.style, layout: { ...baseLayout, direction: "column" } },
      },
      {
        bindings: [],
        children: [],
        id: "14",
        kind: "Input",
        portalTarget: null,
        props: { kind: "input", multiline: false, placeholder: "", value },
        semantics: null,
        style: {
          interaction: { ...baseInteraction, focusable: true },
          layout: {
            ...baseLayout,
            height: { kind: "auto" },
            width: width === undefined ? { kind: "auto" } : { kind: "cells", value: width },
          },
          paint: basePaint,
        },
      },
    ],
    roots: [{ nodeId: "10", surfaceId: "1" }],
  };
}

function withMultilineInput(value: string): SceneSnapshot {
  const root = scene.nodes[0];
  if (root === undefined) throw new Error("multiline input scene root is missing");
  return {
    ...scene,
    nodes: [
      {
        ...root,
        children: ["14"],
        style: { ...root.style, layout: { ...baseLayout, direction: "column" } },
      },
      {
        bindings: [],
        children: [],
        id: "14",
        kind: "Input",
        portalTarget: null,
        props: { kind: "input", multiline: true, placeholder: "", value },
        semantics: null,
        style: {
          interaction: { ...baseInteraction, focusable: true },
          layout: {
            ...baseLayout,
            height: { kind: "auto" },
            width: { kind: "fraction", weight: 1 },
          },
          paint: basePaint,
        },
      },
    ],
    roots: [{ nodeId: "10", surfaceId: "1" }],
  };
}

function withFixedMultilineInput(value: string, width: number, height: number): SceneSnapshot {
  const base = withMultilineInput(value);
  return {
    ...base,
    nodes: base.nodes.map((node) =>
      node.id === "14"
        ? {
            ...node,
            style: {
              ...node.style,
              layout: {
                ...node.style.layout,
                height: { kind: "cells" as const, value: height },
                width: { kind: "cells" as const, value: width },
              },
            },
          }
        : node,
    ),
  };
}

function withInputPaint(
  base: SceneSnapshot,
  paint: SceneSnapshot["nodes"][number]["style"]["paint"],
): SceneSnapshot {
  const inputIndex = base.nodes.findIndex((node) => node.id === "14");
  const input = base.nodes[inputIndex];
  if (input === undefined) throw new Error("multiline input fixture is missing");
  return {
    ...base,
    nodes: base.nodes.toSpliced(inputIndex, 1, {
      ...input,
      style: { ...input.style, paint },
    }),
  };
}

function withScrolledText(offsetColumn: number, offsetRow: number, value: string): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes
      .filter((node) => node.id !== "11")
      .map((node) => {
        if (node.id === "10") {
          return {
            ...node,
            children: ["12"],
            style: { ...node.style, layout: { ...node.style.layout, direction: "column" } },
          };
        }
        if (node.id === "12") {
          return {
            ...node,
            children: ["13"],
            kind: "ScrollArea",
            props: { kind: "scroll-area", offsetColumn, offsetRow },
            style: {
              ...node.style,
              layout: {
                ...node.style.layout,
                direction: "column",
                height: { kind: "fraction", weight: 1 },
                overflow: "clip",
                width: { kind: "fraction", weight: 1 },
              },
            },
          };
        }
        if (node.id === "13") {
          return {
            ...node,
            props: { kind: "text", selectable: true, text: value },
            style: {
              ...node.style,
              layout: {
                ...node.style.layout,
                height: { kind: "cells", value: 3 },
                width: { kind: "cells", value: 6 },
              },
            },
          };
        }
        return node;
      }),
    surfaces: [{ columns: 6, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 2 }],
  };
}

function withScrolledInput(
  offsetColumn: number,
  value: string,
  offsetRow = 0,
  multiline = false,
): SceneSnapshot {
  const root = scene.nodes[0];
  if (root === undefined) throw new Error("input scene root is missing");
  return {
    ...scene,
    nodes: [
      {
        ...root,
        children: ["12"],
        style: { ...root.style, layout: { ...baseLayout, direction: "column" } },
      },
      {
        bindings: [],
        children: ["14"],
        id: "12",
        kind: "ScrollArea",
        portalTarget: null,
        props: { kind: "scroll-area", offsetColumn, offsetRow },
        semantics: null,
        style: {
          interaction: baseInteraction,
          layout: {
            ...baseLayout,
            direction: "column",
            height: { kind: "fraction", weight: 1 },
            overflow: "clip",
            width: { kind: "fraction", weight: 1 },
          },
          paint: basePaint,
        },
      },
      {
        bindings: [],
        children: [],
        id: "14",
        kind: "Input",
        portalTarget: null,
        props: { kind: "input", multiline, placeholder: "", value },
        semantics: null,
        style: {
          interaction: { ...baseInteraction, focusable: true },
          layout: {
            ...baseLayout,
            height: multiline ? { kind: "cells" as const, value: 3 } : { kind: "auto" as const },
            width: { kind: "cells", value: 6 },
          },
          paint: basePaint,
        },
      },
    ],
    roots: [{ nodeId: "10", surfaceId: "1" }],
    surfaces: [{ columns: 4, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 2 }],
  };
}

function withTextValue(value: string): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.id === "13" ? { ...node, props: { kind: "text", selectable: true, text: value } } : node,
    ),
  };
}

function withLinkTexts(
  entries: readonly Readonly<{ readonly text: string; readonly uri: string }>[],
): SceneSnapshot {
  const content = scene.nodes.find((node) => node.id === "12");
  const template = scene.nodes.find((node) => node.id === "13");
  if (content === undefined || template === undefined) throw new Error("link scene is incomplete");
  const linkIds = entries.map((_entry, index) => String(13 + index));
  const links = entries.map((entry, index) => ({
    ...template,
    bindings: [],
    children: [],
    id: linkIds[index] ?? String(13 + index),
    props: { kind: "text" as const, selectable: true, text: entry.text },
    semantics: {
      description: null,
      live: "off" as const,
      name: entry.text,
      relationships: [],
      role: "link" as const,
      sensitive: false,
      state: { checked: null, disabled: false, expanded: null, selected: false },
      value: entry.uri,
    },
  }));
  return {
    ...scene,
    nodes: [
      ...scene.nodes.filter((node) => node.id !== "13" && node.id !== "12"),
      { ...content, children: linkIds },
      ...links,
    ],
  };
}

function hasSourceRange(
  span: SceneRenderResult["frame"]["spans"][number],
): span is SceneRenderResult["frame"]["spans"][number] & {
  readonly sourceStart: number;
  readonly sourceEnd: number;
} {
  return span.sourceStart !== null && span.sourceEnd !== null;
}

function sourceSpans(
  result: SceneRenderResult,
): readonly (SceneRenderResult["frame"]["spans"][number] & {
  readonly sourceStart: number;
  readonly sourceEnd: number;
})[] {
  return result.frame.spans.filter(hasSourceRange);
}

function isBackgroundSpan(span: SceneRenderResult["frame"]["spans"][number]): boolean {
  return span.sourceStart === null && span.sourceEnd === null && span.text.trim() === "";
}

function hasSourceStart(span: SceneRenderResult["frame"]["spans"][number]): boolean {
  return span.sourceStart !== null;
}

function hasFrameLink(
  span: SceneRenderResult["frame"]["spans"][number],
): span is SceneRenderResult["frame"]["spans"][number] & { readonly linkId: string } {
  return span.linkId !== null;
}

function spanWithLinkId(linkId: string) {
  return (span: SceneRenderResult["frame"]["spans"][number]): boolean => span.linkId === linkId;
}

function appendSpanText(
  rows: Map<number, string>,
  span: SceneRenderResult["frame"]["spans"][number],
): void {
  const current = rows.get(span.row);
  if (current === undefined) rows.set(span.row, span.text);
  else rows.set(span.row, `${current}${span.text}`);
}

function compareFrameSpans(
  left: SceneRenderResult["frame"]["spans"][number],
  right: SceneRenderResult["frame"]["spans"][number],
): number {
  const rowDelta = left.row - right.row;
  return rowDelta === 0 ? left.startColumn - right.startColumn : rowDelta;
}

function withFocus(): SceneSnapshot {
  return {
    ...scene,
    nodes: scene.nodes.map((node) =>
      node.id === "11"
        ? {
            ...node,
            style: { ...node.style, interaction: { ...node.style.interaction, focusable: true } },
          }
        : node,
    ),
  };
}

function withOverflowVisibleDescendant(): SceneSnapshot {
  const rootNode = scene.nodes[0];
  if (rootNode === undefined) throw new Error("overflow scene root is missing");
  const root: SceneSnapshot["nodes"][number] = {
    ...rootNode,
    children: ["50"],
    style: { ...rootNode.style, layout: { ...baseLayout, direction: "column" } },
  };
  const collapsedParent = {
    bindings: [],
    children: ["51"],
    id: "50",
    kind: "View" as const,
    portalTarget: null,
    props: { kind: "view" as const, label: null },
    semantics: null,
    style: {
      interaction: { ...baseInteraction, focusable: true },
      layout: {
        ...baseLayout,
        height: { kind: "cells" as const, value: 0 },
        overflow: "visible" as const,
      },
      paint: basePaint,
    },
  };
  const escapedText = {
    bindings: [],
    children: [],
    id: "51",
    kind: "Text" as const,
    portalTarget: null,
    props: { kind: "text" as const, selectable: true, text: "escaped" },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        height: { kind: "cells" as const, value: 1 },
        width: { kind: "cells" as const, value: 7 },
      },
      paint: basePaint,
    },
  };
  return {
    ...scene,
    nodes: [root, collapsedParent, escapedText],
    surfaces: [{ ...scene.surfaces[0], columns: 20, rows: 4 }],
  };
}

function withNestedModal(): SceneSnapshot {
  const modalRoot = {
    bindings: [],
    children: ["31"],
    id: "30",
    kind: "Overlay" as const,
    portalTarget: null,
    props: { kind: "overlay" as const, layer: "modal" as const },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        height: { kind: "cells" as const, value: 2 },
        width: { kind: "cells" as const, value: 12 },
      },
      paint: { ...basePaint, background: "blue" },
    },
  };
  const modalText = {
    bindings: [],
    children: [],
    id: "31",
    kind: "Text" as const,
    portalTarget: null,
    props: { kind: "text" as const, selectable: true, text: "MODAL" },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: { ...baseLayout, height: { kind: "auto" as const } },
      paint: { ...basePaint, foreground: "white" },
    },
  };
  return {
    ...scene,
    nodes: [
      ...scene.nodes.map((node) =>
        node.id === "10" ? { ...node, children: [...node.children, "30"] } : node,
      ),
      modalRoot,
      modalText,
    ],
  };
}

function withModalAction(): SceneSnapshot {
  const modal = withNestedModal();
  return {
    ...modal,
    nodes: modal.nodes.map((node) =>
      node.id === "30"
        ? {
            ...node,
            bindings: [
              {
                actionId: "44",
                commandId: "modal.confirm",
                disabled: false,
                keyboardRoutes: [{ keys: ["Enter"] }],
                pointerRoutes: [{ button: "primary" as const, gesture: "activate" as const }],
                title: "confirm",
              },
            ],
            semantics: {
              description: null,
              live: "off" as const,
              name: "Confirm dialog",
              relationships: [],
              role: "dialog" as const,
              sensitive: false,
              state: { checked: null, disabled: false, expanded: null, selected: false },
              value: null,
            },
            style: {
              ...node.style,
              interaction: { ...node.style.interaction, focusable: true },
            },
          }
        : node,
    ),
  };
}

function withSameLayerBackground(): SceneSnapshot {
  const modalScene = withNestedModal();
  const secondOverlay = {
    bindings: [],
    children: [],
    id: "40",
    kind: "Overlay" as const,
    portalTarget: null,
    props: { kind: "overlay" as const, layer: "modal" as const },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        height: { kind: "cells" as const, value: 2 },
        width: { kind: "cells" as const, value: 12 },
      },
      paint: { ...basePaint, background: "red" },
    },
  };
  return {
    ...modalScene,
    nodes: modalScene.nodes
      .map((node) => (node.id === "10" ? { ...node, children: [...node.children, "40"] } : node))
      .concat(secondOverlay),
  };
}

function withModalSurface(): SceneSnapshot {
  const modalRoot = {
    bindings: [],
    children: ["21"],
    id: "20",
    kind: "Overlay" as const,
    portalTarget: null,
    props: { kind: "overlay" as const, layer: "modal" as const },
    semantics: {
      description: null,
      live: "off" as const,
      name: "Modal",
      relationships: [],
      role: "dialog" as const,
      sensitive: false,
      state: { checked: null, disabled: false, expanded: null, selected: false },
      value: null,
    },
    style: {
      interaction: baseInteraction,
      layout: {
        ...baseLayout,
        direction: "column" as const,
        height: { kind: "cells" as const, value: 4 },
        width: { kind: "cells" as const, value: 20 },
      },
      paint: { ...basePaint, background: "blue" },
    },
  };
  const modalText = {
    bindings: [],
    children: [],
    id: "21",
    kind: "Text" as const,
    portalTarget: null,
    props: { kind: "text" as const, selectable: true, text: "MODAL CONTENT" },
    semantics: null,
    style: {
      interaction: baseInteraction,
      layout: { ...baseLayout, height: { kind: "auto" as const } },
      paint: { ...basePaint, foreground: "white" },
    },
  };
  return {
    ...scene,
    nodes: [...scene.nodes, modalRoot, modalText],
    roots: [...scene.roots, { nodeId: "20", surfaceId: "2" }],
    surfaces: [
      ...scene.surfaces,
      { columns: 20, id: "2", kind: "fixed", ownership: "owned-region", rows: 4 },
    ],
  };
}

function withNestedButton(): SceneSnapshot {
  return {
    baseRevision: null,
    nodes: [
      {
        bindings: [],
        children: ["40"],
        id: "10",
        kind: "View",
        portalTarget: null,
        props: { kind: "view", label: null },
        semantics: null,
        style: { interaction: baseInteraction, layout: baseLayout, paint: basePaint },
      },
      {
        bindings: [
          {
            actionId: "42",
            commandId: "button.activate",
            disabled: false,
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ button: "primary", gesture: "activate" }],
            title: "activate",
          },
        ],
        children: ["41"],
        id: "40",
        kind: "View",
        portalTarget: null,
        props: { kind: "view", label: null },
        semantics: null,
        style: {
          interaction: { ...baseInteraction, focusable: true },
          layout: {
            ...baseLayout,
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: 12 },
          },
          paint: basePaint,
        },
      },
      {
        bindings: [],
        children: [],
        id: "41",
        kind: "Text",
        portalTarget: null,
        props: { kind: "text", selectable: false, text: "Run" },
        semantics: null,
        style: {
          interaction: baseInteraction,
          layout: { ...baseLayout, height: { kind: "auto" } },
          paint: basePaint,
        },
      },
    ],
    revision: "2",
    roots: [{ nodeId: "10", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [{ columns: 20, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 4 }],
  };
}

function withNestedButtonBackground(): SceneSnapshot {
  const nestedScene = withNestedButton();
  return {
    ...nestedScene,
    nodes: nestedScene.nodes.map((node) =>
      node.id === "41"
        ? {
            ...node,
            style: { ...node.style, paint: { ...node.style.paint, background: "blue" } },
          }
        : node,
    ),
  };
}

function nestedButtonParentId(nodeId: string): bigint | null {
  switch (nodeId) {
    case "40":
      return 10n;
    case "41":
      return 40n;
    default:
      return null;
  }
}

function nestedColumnPanels(): SceneSnapshot {
  const panelLayout = {
    ...baseLayout,
    height: { kind: "auto" as const },
    width: { kind: "fraction" as const, weight: 1 },
  };
  const textLayout = {
    ...baseLayout,
    height: { kind: "auto" as const },
    width: { kind: "fraction" as const, weight: 1 },
  };
  const view = (
    id: string,
    children: readonly string[],
    layout: SceneSnapshot["nodes"][number]["style"]["layout"],
  ): SceneSnapshot["nodes"][number] => ({
    bindings: [],
    children,
    id,
    kind: "View",
    portalTarget: null,
    props: { kind: "view", label: null },
    semantics: null,
    style: { interaction: baseInteraction, layout, paint: basePaint },
  });
  const text = (id: string, value: string): SceneSnapshot["nodes"][number] => ({
    bindings: [],
    children: [],
    id,
    kind: "Text",
    portalTarget: null,
    props: { kind: "text", selectable: true, text: value },
    semantics: null,
    style: { interaction: baseInteraction, layout: textLayout, paint: basePaint },
  });
  return {
    baseRevision: null,
    nodes: [
      view("100", ["101", "103", "105"], {
        ...baseLayout,
        direction: "column",
        height: { kind: "fraction", weight: 1 },
        width: { kind: "fraction", weight: 1 },
      }),
      view("101", ["102"], panelLayout),
      text("102", "workspace overview"),
      view("103", ["104"], panelLayout),
      text("104", "recent activity"),
      view("105", ["106"], panelLayout),
      text("106", "jobs"),
    ],
    revision: "1",
    roots: [{ nodeId: "100", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [{ columns: 40, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 6 }],
  };
}

function createCallerProxyProbe(): Readonly<{
  readonly scene: SceneSnapshot;
  readonly nodesReads: () => number;
}> {
  const candidate = {
    ...structuredClone(scene),
    nodes: structuredClone(scene.nodes).map((node) => ({ ...node })),
  };
  let nodesReads = 0;
  const proxied = new Proxy(candidate, {
    get(target, property) {
      if (property === "nodes") {
        nodesReads += 1;
        const textIndex = target.nodes.findIndex((node) => node.id === "13");
        const textNode = target.nodes[textIndex];
        if (textNode !== undefined) {
          target.nodes[textIndex] = {
            ...textNode,
            props: { kind: "text", selectable: true, text: "caller mutation" },
          };
        }
      }
      const descriptor = Object.getOwnPropertyDescriptor(target, property);
      const value: unknown = descriptor?.value;
      return value;
    },
  });
  return Object.freeze({ nodesReads: () => nodesReads, scene: proxied });
}

function createAdmissionMutationProbe(): Readonly<{
  readonly scene: SceneSnapshot;
  readonly mutations: () => number;
}> {
  const candidate = {
    ...structuredClone(scene),
    nodes: structuredClone(scene.nodes).map((node) => ({ ...node })),
  };
  let mutations = 0;
  const proxied = new Proxy(candidate, {
    getOwnPropertyDescriptor(target, property) {
      const descriptor = Object.getOwnPropertyDescriptor(target, property);
      if (property === "nodes" && descriptor !== undefined && mutations === 0) {
        mutations += 1;
        const textIndex = target.nodes.findIndex((node) => node.id === "13");
        const textNode = target.nodes[textIndex];
        if (textNode !== undefined) {
          target.nodes = target.nodes.map((node) =>
            node === textNode
              ? { ...node, props: { kind: "text", selectable: true, text: "late mutation" } }
              : node,
          );
        }
      }
      return descriptor;
    },
  });
  return Object.freeze({ mutations: () => mutations, scene: proxied });
}

function createPostAdmissionMutationProbe(): Readonly<{
  readonly options: SceneRenderOptions;
  readonly scene: SceneSnapshot;
  readonly mutations: () => number;
}> {
  const candidate = {
    ...structuredClone(scene),
    nodes: structuredClone(scene.nodes).map((node) => ({ ...node })),
  };
  let mutations = 0;
  const options: SceneRenderOptions = {
    get profile() {
      if (mutations === 0) {
        mutations += 1;
        const textIndex = candidate.nodes.findIndex((node) => node.id === "13");
        const textNode = candidate.nodes[textIndex];
        if (textNode !== undefined) {
          candidate.nodes[textIndex] = {
            ...textNode,
            props: {
              kind: "text",
              selectable: true,
              text: "post-admission mutation\nsecond line\nthird line",
            },
          };
        }
      }
      return undefined;
    },
    viewport: { columns: 20, rows: 4 },
  };
  return Object.freeze({ mutations: () => mutations, options, scene: candidate });
}

function createRenderOptionsViewportProbe(): Readonly<{
  readonly options: SceneRenderOptions;
  readonly viewportReads: () => number;
}> {
  let viewportReads = 0;
  const options: SceneRenderOptions = {
    get viewport() {
      viewportReads += 1;
      return viewportReads === 1 ? { columns: 20, rows: 4 } : { columns: 1, rows: 1 };
    },
  };
  return Object.freeze({ options, viewportReads: () => viewportReads });
}

function createRenderOptionsCursorProbe(): Readonly<{
  readonly cursor: { column: number; row: number; shape: "bar"; visible: boolean };
  readonly options: SceneRenderOptions;
}> {
  const cursor = { column: 1, row: 0, shape: "bar" as const, visible: true };
  const options: SceneRenderOptions = {
    cursor,
    get profile() {
      cursor.column = 0;
      return undefined;
    },
    viewport: { columns: 20, rows: 4 },
  };
  return Object.freeze({ cursor, options });
}

describe("SyTUI scene render pipeline", () => {
  it("admits safe semantic links into bounded CellFrame records and spans", () => {
    const result = requireResult(
      renderScene(
        withLinkTexts([
          { text: "docs", uri: "https://example.test/docs" },
          { text: "mail", uri: "mailto:docs@example.test" },
          { text: "again", uri: "https://example.test/docs" },
          { text: "http", uri: "http://example.test/docs" },
        ]),
        { viewport: { columns: 80, rows: 4 } },
      ),
    );

    expect(result.frame.links).toEqual([
      { id: "0", uri: "https://example.test/docs" },
      { id: "1", uri: "mailto:docs@example.test" },
      { id: "2", uri: "http://example.test/docs" },
    ]);
    expect(new Set(result.frame.links.map((link) => link.id)).size).toBe(result.frame.links.length);
    const linkedSpans = result.frame.spans.filter(hasFrameLink).toSorted(compareFrameSpans);
    expect(
      linkedSpans
        .filter(spanWithLinkId("0"))
        .map((span) => span.text)
        .join(""),
    ).toBe("docsagain");
    expect(
      linkedSpans
        .filter(spanWithLinkId("1"))
        .map((span) => span.text)
        .join(""),
    ).toBe("mail");
    expect(
      linkedSpans
        .filter(spanWithLinkId("2"))
        .map((span) => span.text)
        .join(""),
    ).toBe("http");
  });

  it("keeps control-bearing semantic link values as inert text", () => {
    const escape = String.fromCharCode(0x1b);
    const bell = String.fromCharCode(0x07);
    const result = requireResult(
      renderScene(
        withLinkTexts([
          {
            text: "escape",
            uri: `https://example.test/docs${escape}]8;;evil${bell}`,
          },
          {
            text: "line",
            uri: `mailto:docs@example.test${String.fromCharCode(0x2028)}`,
          },
        ]),
        { viewport: { columns: 80, rows: 4 } },
      ),
    );

    expect(result.frame.links).toEqual([]);
    expect(result.frame.spans.every((span) => span.linkId === null)).toBe(true);
    expect(
      result.frame.spans
        .toSorted(compareFrameSpans)
        .map((span) => span.text)
        .join(""),
    ).toBe("escapeline");
  });

  it("keeps unsafe semantic link values as inert text", () => {
    const result = requireResult(
      renderScene(withLinkTexts([{ text: "unsafe", uri: "javascript:alert(1)" }]), {
        viewport: { columns: 80, rows: 4 },
      }),
    );

    expect(result.frame.links).toEqual([]);
    expect(result.frame.spans.every((span) => span.linkId === null)).toBe(true);
    expect(result.frame.spans.map((span) => span.text).join("")).toBe("unsafe");
  });

  it.each([20, 40, 80, 120])("composes a complete frame at %d columns", (columns) => {
    const result = requireResult(renderScene(scene, { viewport: { columns, rows: 4 } }));
    expect(result.frame.cells).toHaveLength(columns * 4);
    expect(result.frame.frameHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(result.frame.spans.some((span) => span.hitOwner !== null)).toBe(true);
    expect(result.frame.spans.some((span) => span.semanticOwner !== "0")).toBe(true);
    expect(result.layout.placements.find((placement) => placement.id === "11")?.rect).toEqual({
      height: 4,
      width: 8,
      x: 0,
      y: 0,
    });
    expect(result.hitRegions.length).toBeGreaterThan(0);
  });

  it.each([20, 40, 80, 120])(
    "keeps wrapped text inside the %d-column frame without dropping source units",
    (columns) => {
      const source = "\tone three";
      const result = requireResult(
        renderScene(withResponsiveText(), { viewport: { columns, rows: 4 } }),
      );
      const spans = result.frame.spans.map((span) => {
        expect(span.sourceStart).not.toBeNull();
        expect(span.sourceEnd).not.toBeNull();
        return {
          ...span,
          sourceEnd: Number(span.sourceEnd),
          sourceStart: Number(span.sourceStart),
        };
      });
      const occupied = new Set<string>();
      for (const span of spans) {
        expect(span.row).toBeGreaterThanOrEqual(0);
        expect(span.row).toBeLessThan(4);
        expect(span.startColumn).toBeGreaterThanOrEqual(0);
        expect(span.startColumn + span.width).toBeLessThanOrEqual(columns);
        for (let offset = 0; offset < span.width; offset += 1) {
          const cell = `${span.row}:${span.startColumn + offset}`;
          expect(occupied.has(cell)).toBe(false);
          occupied.add(cell);
        }
      }
      expect(
        spans
          .toSorted((left, right) => left.sourceStart - right.sourceStart)
          .map((span) => source.slice(span.sourceStart, span.sourceEnd))
          .join(""),
      ).toBe(source);
    },
  );

  it("keeps renderer lines and caret aligned for every editor hard-break form", () => {
    const value = "one\r\ntwo\rthree\u0085four\u2028five\u2029six\u000bseven\u000cend";
    const lines = [
      ["one", 2],
      ["two", 1],
      ["three", 1],
      ["four", 1],
      ["five", 1],
      ["six", 1],
      ["seven", 1],
      ["end", 0],
    ] as const;
    let offset = 0;
    let lineStart = 0;
    for (const [index, [line, separatorLength]] of lines.entries()) {
      const result = requireResult(
        renderScene(withFixedMultilineInput(value, 12, 1), {
          focusedNodeId: "14",
          inputSelection: {
            cursor: lineStart,
            viewport: { leftColumn: 0, topLine: index },
          },
          viewport: { columns: 12, rows: 1 },
        }),
      );
      expect(
        sourceSpans(result)
          .map((span) => span.text)
          .join(""),
      ).toBe(line);
      expect(result.frame.cursor).toMatchObject({ row: 0, visible: true });
      offset += line.length;
      offset += separatorLength;
      lineStart = offset;
    }
  });

  it("keeps a caret before a hard break on the preceding rendered line", () => {
    const value = "one\r\ntwo";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 12, 2), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: "one".length,
          viewport: { leftColumn: 0, topLine: 0 },
        },
        viewport: { columns: 12, rows: 2 },
      }),
    );

    expect(
      sourceSpans(result)
        .map((span) => span.text)
        .join(""),
    ).toBe("onetwo");
    expect(result.frame.cursor).toMatchObject({ column: 3, row: 0, visible: true });
  });

  it.each([
    ["\r\n", 2],
    ["\r", 1],
    ["\u0085", 1],
    ["\u2028", 1],
    ["\u2029", 1],
    ["\u000b", 1],
    ["\u000c", 1],
  ] as const)("keeps implicit carets aligned after %j", (lineBreak, length) => {
    const value = `one${lineBreak}two`;
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 12, 2), {
        focusedNodeId: "14",
        inputSelection: { cursor: "one".length + length },
        viewport: { columns: 12, rows: 2 },
      }),
    );
    expect(
      sourceSpans(result)
        .map((span) => span.text)
        .join(""),
    ).toBe("onetwo");
    expect(result.frame.cursor).toMatchObject({ column: 0, row: 1, visible: true });
  });

  it.each([
    ["\r\n", 2],
    ["\r", 1],
    ["\u0085", 1],
    ["\u2028", 1],
    ["\u2029", 1],
    ["\u000b", 1],
    ["\u000c", 1],
  ] as const)("keeps implicit carets visible on the blank line after %j", (lineBreak, length) => {
    const value = `one${lineBreak}`;
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 12, 2), {
        focusedNodeId: "14",
        inputSelection: { cursor: "one".length + length },
        viewport: { columns: 12, rows: 2 },
      }),
    );
    expect(
      sourceSpans(result)
        .map((span) => span.text)
        .join(""),
    ).toBe("one");
    expect(result.frame.cursor).toMatchObject({ column: 0, row: 1, visible: true });
  });

  it("renders every terminal hard break as one space in single-line inputs", () => {
    const value = "one\r\ntwo\rthree\u000bfour\u000cfive\u0085six\u2028seven\u2029eight";
    const result = requireResult(
      renderScene(withInput(value), {
        focusedNodeId: "14",
        inputSelection: { cursor: value.length },
        viewport: { columns: 80, rows: 2 },
      }),
    );

    expect(
      sourceSpans(result)
        .map((span) => span.text)
        .join(""),
    ).toBe("one two three four five six seven eight");
  });

  it.each([20, 40, 80, 120])(
    "preserves tab stops and wide clusters at the %d-column boundary",
    (columns) => {
      const source = "\t界alpha beta gamma";
      const result = requireResult(
        renderScene(withTextValue(source), { viewport: { columns, rows: 4 } }),
      );
      const spans = sourceSpans(result);
      const tab = spans.find((span) => span.sourceStart === 0);
      const wide = spans.find((span) => span.text === "界");

      expect(tab).toMatchObject({ text: "    ", width: 4 });
      expect(wide).toMatchObject({ text: "界", width: 2 });
      expect(
        spans
          .toSorted((left, right) => left.sourceStart - right.sourceStart)
          .map((span) => source.slice(span.sourceStart, span.sourceEnd))
          .join(""),
      ).toBe(source);
    },
  );

  it("uses a legal word boundary for narrow scene text", () => {
    const source = "alpha beta";
    const result = requireResult(
      renderScene(withTextValue(source), { viewport: { columns: 14, rows: 4 } }),
    );
    const spans = sourceSpans(result);
    const byRow = new Map<number, string>();
    for (const span of spans) appendSpanText(byRow, span);
    expect([...byRow.values()]).toEqual(["alpha ", "beta"]);
    expect(
      spans
        .toSorted((left, right) => left.sourceStart - right.sourceStart)
        .map((span) => source.slice(span.sourceStart, span.sourceEnd))
        .join(""),
    ).toBe(source);
  });

  it.each([
    ["CJK", "界界", ["界", "界"]],
    ["emoji", "👩‍💻x", ["👩‍💻", "x"]],
    ["combining", "a\u0301界", ["a\u0301", "界"]],
  ])("keeps %s clusters intact while wrapping", (_label, source, expectedRows) => {
    const result = requireResult(
      renderScene(withTextValue(source), { viewport: { columns: 10, rows: 4 } }),
    );
    const spans = sourceSpans(result);
    const byRow = new Map<number, string>();
    for (const span of spans) appendSpanText(byRow, span);
    expect([...byRow.values()]).toEqual(expectedRows);
    expect(
      spans
        .toSorted((left, right) => left.sourceStart - right.sourceStart)
        .map((span) => source.slice(span.sourceStart, span.sourceEnd))
        .join(""),
    ).toBe(source);
  });

  it.each([
    [10_000, 20, 20],
    [5_000, 20, 10],
    [1_234, 100, 12],
  ])("converts %d basis points to an exact percentage", (basisPoints, columns, expectedWidth) => {
    const result = requireResult(
      renderScene(withSidebarPercent(basisPoints), { viewport: { columns, rows: 4 } }),
    );
    expect(result.layout.placements.find((placement) => placement.id === "11")?.rect.width).toBe(
      expectedWidth,
    );
  });

  it("uses measured soft-wrap rows without clipping long text", () => {
    const result = requireResult(
      renderScene(withLongText(), { viewport: { columns: 20, rows: 4 } }),
    );
    const textPlacement = result.layout.placements.find((placement) => placement.id === "13");
    expect(textPlacement?.rect.height).toBe(4);
    expect(result.frame.spans.some((span) => span.row > 0)).toBe(true);
  });

  it("keeps the empty row after a trailing line break in auto-height text", () => {
    const result = requireResult(
      renderScene(withTextValue("value\n"), { viewport: { columns: 20, rows: 4 } }),
    );
    const textPlacement = requirePlacement(result, "13");
    const textSpans = sourceSpans(result);

    expect(textPlacement.rect.height).toBe(2);
    expect(textSpans.map((span) => span.text).join("")).toBe("value");
    expect(result.frame.spans.some((span) => span.row === 1)).toBe(false);
  });

  it("renders scrolled content from its logical origin before clipping", () => {
    const horizontal = requireResult(
      renderScene(withScrolledText(2, 0, "abcdef"), { viewport: { columns: 6, rows: 2 } }),
    );
    expect(horizontal.frame.spans.map((span) => [span.text, span.row, span.startColumn])).toEqual([
      ["c", 0, 0],
      ["d", 0, 1],
      ["e", 0, 2],
      ["f", 0, 3],
    ]);

    const vertical = requireResult(
      renderScene(withScrolledText(0, 1, "a\nb\nc"), { viewport: { columns: 6, rows: 2 } }),
    );
    expect(vertical.frame.spans.map((span) => [span.text, span.row, span.startColumn])).toEqual([
      ["b", 0, 0],
      ["c", 1, 0],
    ]);
  });

  it("uses child content for intrinsic heights of nested column containers", () => {
    const result = requireResult(
      renderScene(nestedColumnPanels(), { viewport: { columns: 40, rows: 6 } }),
    );
    const panels = ["101", "103", "105"].map((id) => requirePlacement(result, id));

    expect(panels.map((placement) => placement.rect.y)).toEqual([0, 1, 2]);
    expect(panels.every((placement) => placement.rect.height > 0)).toBe(true);
    expect(panels.map((placement) => placement.rect.height)).toEqual([1, 1, 1]);
  });

  it("derives clip-aware accessibility, focus, and hit artifacts from the same layout", () => {
    const result = requireResult(
      renderScene(withFocus(), { focusedNodeId: "11", viewport: { columns: 20, rows: 4 } }),
    );
    expect(result.focusOrder).toEqual([11n]);
    expect(result.focusScopes).toMatchObject([{ id: "root", nodeIds: [11n] }]);
    expect(result.accessibility.focusedNodeId).toBe("11");
    expect(result.accessibility.nodes.find((node) => node.id === "11")?.bounds).toEqual({
      column: 0,
      coordinateSpace: "surface-cells",
      height: 4,
      row: 0,
      width: 8,
    });
    expect(result.hitRegions.find((region) => region.targetId === 11n)?.clipRect).toEqual({
      column: 0,
      height: 4,
      row: 0,
      width: 8,
    });
  });

  it("does not route visible overflow descendants through clipped owners", () => {
    const result = requireResult(
      renderScene(withOverflowVisibleDescendant(), { viewport: { columns: 20, rows: 4 } }),
    );
    const childRegion = result.hitRegions.find((region) => region.targetId === 51n);
    const parentTarget = result.targets.find((target) => target.nodeId === 50n);

    expect(childRegion).toMatchObject({ ownerId: 51n, targetId: 51n, visible: true });
    expect(parentTarget).toMatchObject({ focusable: false, nodeId: 50n, visible: false });
    expect(result.focusOrder).toEqual([]);
    expect(result.frame.spans.find((span) => span.text === "e")?.hitOwner).not.toBeNull();
  });

  it("keeps view labels semantic-only instead of painting them with children", () => {
    const result = requireResult(renderScene(scene, { viewport: { columns: 20, rows: 4 } }));
    expect(result.frame.spans.some((span) => span.text.includes("Side"))).toBe(false);
    expect(result.accessibility.nodes.find((node) => node.id === "11")?.name).toBe("Sidebar");
  });

  it("keeps Unicode continuations and owner spans intact after layout offsets", () => {
    const result = requireResult(renderScene(scene, { viewport: { columns: 20, rows: 4 } }));
    const wideSpan = result.frame.spans.find((span) => span.text === "界");
    expect(wideSpan).toMatchObject({ row: 0, startColumn: 16, width: 2 });
    expect(result.frame.cells).toContainEqual({
      headOffset: 1,
      kind: "continuation",
      spanId: wideSpan?.id,
    });
  });

  it("routes nested passive text through its actionable ancestor without changing the target", () => {
    const nestedScene = withNestedButton();
    const result = requireResult(renderScene(nestedScene, { viewport: { columns: 20, rows: 4 } }));
    const textRegion = result.hitRegions.find((region) => region.targetId === 41n);
    expect(textRegion).toMatchObject({ ownerId: 40n, targetId: 41n, pointerEvents: "auto" });
    expect(
      result.frame.spans
        .filter((span) => span.text.length > 0)
        .every((span) => span.hitOwner !== null),
    ).toBe(true);

    const hitTester = new HitTester();
    expect(hitTester.replace(result.hitRegions)).toEqual({ ok: true, value: true });
    const dispatcher = new EventDispatcher();
    for (const node of nestedScene.nodes) {
      const registered = dispatcher.registerTarget({
        disabled: node.style.interaction.disabled,
        focusable: node.style.interaction.focusable,
        layer: "content",
        nodeId: BigInt(node.id),
        parentId: nestedButtonParentId(node.id),
        pointerEvents: node.style.interaction.pointerEvents,
        visible: true,
      });
      expect(registered).toEqual({ ok: true, value: true });
    }
    const router = new PointerRouter(hitTester, dispatcher);
    const press = router.press({
      button: "primary",
      column: 0,
      gesture: "activate",
      kind: "pointer",
      phase: "press",
      pointerId: 1,
      row: 0,
    });
    expect(press).toMatchObject({
      ok: true,
      value: {
        event: { event: { targetId: 41n }, path: [41n, 40n, 10n] },
        ownerId: 40n,
        targetId: 41n,
      },
    });
    const release = router.release({
      button: "primary",
      column: 0,
      gesture: "activate",
      kind: "pointer",
      phase: "release",
      pointerId: 1,
      row: 0,
    });
    expect(release).toMatchObject({
      ok: true,
      value: { activated: true, cancelled: false, ownerId: 40n, targetId: 41n },
    });
  });

  it("keeps passive descendant background cells owned by the actionable ancestor", () => {
    const result = requireResult(
      renderScene(withNestedButtonBackground(), { viewport: { columns: 20, rows: 4 } }),
    );
    const backgroundSpans = result.frame.spans.filter(isBackgroundSpan);
    const textOwner = result.frame.spans.find(hasSourceStart)?.hitOwner;
    expect(backgroundSpans.length).toBeGreaterThan(0);
    expect(textOwner).not.toBeNull();
    expect(backgroundSpans.every((span) => span.hitOwner === textOwner)).toBe(true);
  });

  it("is deterministic for replayed admitted scenes", () => {
    const first = requireResult(renderScene(scene, { viewport: { columns: 80, rows: 4 } }));
    const second = requireResult(
      renderScene(structuredClone(scene), { viewport: { columns: 80, rows: 4 } }),
    );
    expect(second.frame).toEqual(first.frame);
    expect(second.layout).toEqual(first.layout);
  });

  it("renders the admitted snapshot instead of traversing a caller proxy", () => {
    const probe = createCallerProxyProbe();

    const result = requireResult(renderScene(probe.scene, { viewport: { columns: 20, rows: 4 } }));

    expect(probe.nodesReads()).toBe(0);
    expect(result.frame.spans.map((span) => span.text).join("")).toContain("content");
    expect(result.frame.spans.some((span) => span.text === "caller mutation")).toBe(false);
  });

  it("keeps the first admitted value when the caller mutates during admission", () => {
    const probe = createAdmissionMutationProbe();

    const result = requireResult(renderScene(probe.scene, { viewport: { columns: 20, rows: 4 } }));

    expect(probe.mutations()).toBe(1);
    expect(result.frame.spans.map((span) => span.text).join("")).toContain("content");
    expect(result.frame.spans.some((span) => span.text === "late mutation")).toBe(false);
  });

  it("keeps frame, layout, and accessibility on the admitted snapshot after caller mutation", () => {
    const expected = requireResult(renderScene(scene, { viewport: { columns: 20, rows: 4 } }));
    const probe = createPostAdmissionMutationProbe();

    const result = requireResult(renderScene(probe.scene, probe.options));

    expect(probe.mutations()).toBe(1);
    expect(result.frame).toEqual(expected.frame);
    expect(result.layout).toEqual(expected.layout);
    expect(result.accessibility).toEqual(expected.accessibility);
  });

  it("derives every render artifact from one immutable viewport snapshot", () => {
    const probe = createRenderOptionsViewportProbe();

    const result = requireResult(renderScene(scene, probe.options));

    expect(probe.viewportReads()).toBe(1);
    expect(result.layout.viewport).toEqual({ columns: 20, rows: 4 });
    expect(result.frame.cells).toHaveLength(80);
    expect(result.frame.spans.map((span) => span.text).join("")).toContain("content");
  });

  it("snapshots cursor fields before later option getters can mutate them", () => {
    const probe = createRenderOptionsCursorProbe();

    const result = requireResult(renderScene(scene, probe.options));

    expect(probe.cursor.column).toBe(0);
    expect(result.frame.cursor).toEqual({ column: 1, row: 0, shape: "bar", visible: true });
  });

  it.each([
    ["界", undefined, { column: 2, row: 0 }],
    ["e\u0301", undefined, { column: 1, row: 0 }],
    ["a\nb", 2, { column: 2, row: 0 }],
  ] as const)(
    "derives an input cursor after grapheme and resize-aware layout for %j",
    (value, offset, expected) => {
      const result = requireResult(
        renderScene(withInput(value), {
          inputSelection: { cursor: offset },
          focusedNodeId: "14",
          viewport: { columns: 20, rows: 4 },
        }),
      );
      expect(result.frame.cursor).toMatchObject(expected);
    },
  );

  it.each([
    ["\r\n", 2],
    ["\r", 1],
    ["\u0085", 1],
    ["\u2028", 1],
    ["\u2029", 1],
    ["\u000b", 1],
    ["\u000c", 1],
  ] as const)("keeps single-line %j source offsets aligned", (lineBreak, length) => {
    const value = `a${lineBreak}b`;
    const result = requireResult(
      renderScene(withInput(value), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: 1 + length,
          selectionEnd: 1 + length,
          selectionStart: 1,
        },
        viewport: { columns: 20, rows: 2 },
      }),
    );
    const source = sourceSpans(result);
    expect(source.map((span) => span.text).join("")).toBe("a b");
    expect(source.find((span) => span.text === " ")).toMatchObject({
      sourceEnd: 1 + length,
      sourceStart: 1,
    });
    const selected = source.find((span) => span.text === " ");
    expect(result.frame.styles.find((style) => style.id === selected?.styleId)).toMatchObject({
      background: "blue",
    });
    expect(result.frame.cursor).toMatchObject({ column: 2, row: 0, visible: true });
  });

  it("rejects an input selection outside the value instead of silently moving the caret", () => {
    const result = renderScene(withInput("abc"), {
      focusedNodeId: "14",
      inputSelection: { cursor: 4 },
      viewport: { columns: 20, rows: 4 },
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a caret outside its input selection range", () => {
    const result = renderScene(withInput("abc"), {
      focusedNodeId: "14",
      inputSelection: { cursor: 0, selectionStart: 1, selectionEnd: 2 },
      viewport: { columns: 20, rows: 4 },
    });
    expect(result.ok).toBe(false);
  });

  it("keeps a single-line input tail and cursor inside after a viewport resize", () => {
    const result = requireResult(
      renderScene(withInput("abcdef"), {
        focusedNodeId: "14",
        inputSelection: { cursor: 6 },
        viewport: { columns: 2, rows: 2 },
      }),
    );

    expect(result.frame.cursor).toMatchObject({ column: 1, row: 0 });
    expect(result.frame.spans.map((span) => span.text).join("")).toBe("f");
  });

  it("does not place a single-line caret before an omitted wide tail", () => {
    const value = "a👩‍💻";
    const result = requireResult(
      renderScene(withInput(value, 2), {
        focusedNodeId: "14",
        inputSelection: { cursor: value.length },
        viewport: { columns: 2, rows: 2 },
      }),
    );

    expect(result.frame.spans.map((span) => span.text)).toEqual(["a"]);
    expect(result.frame.cursor).toBeNull();
  });

  it.each([20, 40, 80, 120])(
    "renders multiline input text and caret inside the %d-column frame",
    (columns) => {
      const value = "alpha 界 beta\n" + "second 👩‍💻 line ".repeat(3) + "\nthird row";
      const result = requireResult(
        renderScene(withMultilineInput(value), {
          focusedNodeId: "14",
          inputSelection: { cursor: value.length },
          viewport: { columns, rows: 8 },
        }),
      );
      const placement = requirePlacement(result, "14");
      const spans = sourceSpans(result);

      expect(placement.rect.width).toBe(columns);
      expect(placement.rect.height).toBeGreaterThan(0);
      expect(placement.clippedRect).toEqual(placement.rect);
      expect(spans.length).toBeGreaterThan(0);
      for (const span of spans) {
        expect(span.row).toBeGreaterThanOrEqual(0);
        expect(span.row).toBeLessThan(8);
        expect(span.startColumn).toBeGreaterThanOrEqual(0);
        expect(span.startColumn + span.width).toBeLessThanOrEqual(columns);
        expect(span.sourceStart).toBeGreaterThanOrEqual(0);
        expect(span.sourceEnd).toBeLessThanOrEqual(value.length);
        expect(span.sourceEnd).toBeGreaterThan(span.sourceStart);
      }
      expect(
        spans
          .toSorted((left, right) => left.sourceStart - right.sourceStart)
          .map((span) => value.slice(span.sourceStart, span.sourceEnd))
          .join(""),
      ).toBe(value.replace(/\n/gu, ""));
      expect(result.frame.cursor).not.toBeNull();
      expect(result.frame.cursor?.shape).toBe("bar");
      expect(result.frame.cursor?.visible).toBe(true);
      expect(result.frame.cursor?.column).toBeLessThan(columns);
      expect(result.frame.cursor?.row).toBeLessThan(8);
    },
  );

  it.each([
    ["top", 0, ["top", "middle"], 0],
    ["middle", "top\n".length + "middle\n".length, ["middle", "bottom"], 1],
    ["end", "top\nmiddle\nbottom".length, ["middle", "bottom"], 1],
  ] as const)(
    "reveals the %s editor window and keeps its caret visible",
    (_label, cursor, expectedRows, expectedCursorRow) => {
      const value = "top\nmiddle\nbottom";
      const result = requireResult(
        renderScene(withFixedMultilineInput(value, 20, 2), {
          focusedNodeId: "14",
          inputSelection: { cursor },
          viewport: { columns: 20, rows: 2 },
        }),
      );
      const rows = new Map<number, string>();
      for (const span of sourceSpans(result)) appendSpanText(rows, span);
      expect([...rows.values()]).toEqual(expectedRows);
      expect(result.frame.cursor).toMatchObject({ row: expectedCursorRow, visible: true });
    },
  );

  it("reveals the tail of a wrapped editor line instead of clipping the caret", () => {
    const value = "alpha beta gamma";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 5, 2), {
        focusedNodeId: "14",
        inputSelection: { cursor: value.length },
        viewport: { columns: 5, rows: 2 },
      }),
    );
    const renderedText = sourceSpans(result)
      .toSorted(compareFrameSpans)
      .map((span) => span.text)
      .join("");
    expect(renderedText).toContain("gamma");
    expect(result.frame.cursor).toMatchObject({ row: 1, column: 4, visible: true });
  });

  it("does not clamp a caret at the terminal right edge into the last cell", () => {
    const value = "abcd";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 4, 1), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: value.length,
          viewport: { leftColumn: 0, topLine: 0 },
        },
        viewport: { columns: 4, rows: 1 },
      }),
    );

    expect(
      sourceSpans(result)
        .map((span) => span.text)
        .join(""),
    ).toBe(value);
    expect(result.frame.cursor).toBeNull();
  });

  it("honors an explicit controller viewport for multiline input", () => {
    const value = "top\nmiddle\nbottom";
    const cursor = "top\nmidd".length;
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 5, 2), {
        focusedNodeId: "14",
        inputSelection: {
          cursor,
          viewport: { leftColumn: 2, topLine: 1 },
        },
        viewport: { columns: 5, rows: 2 },
      }),
    );

    expect(
      sourceSpans(result)
        .map((span) => span.text)
        .join(""),
    ).toBe("ddlettom");
    expect(result.frame.cursor).toMatchObject({ column: 2, row: 0, visible: true });
  });

  it("clips each explicitly positioned editor line without wrapping its horizontal window", () => {
    const value = "alpha beta\nsecond line";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 5, 2), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: 0,
          viewport: { leftColumn: 2, topLine: 0 },
        },
        viewport: { columns: 5, rows: 2 },
      }),
    );

    expect(
      sourceSpans(result)
        .toSorted(compareFrameSpans)
        .map((span) => span.text)
        .join(""),
    ).toBe("pha bcond ");
    expect(result.frame.cursor).toBeNull();
  });

  it("clamps an explicit viewport beyond the document tail", () => {
    const value = "top\nmiddle\nbottom";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 20, 2), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: value.length,
          viewport: { leftColumn: 0, topLine: 99 },
        },
        viewport: { columns: 20, rows: 2 },
      }),
    );
    expect(
      sourceSpans(result)
        .map((span) => span.text)
        .join(""),
    ).toBe("middlebottom");
    expect(result.frame.cursor).toMatchObject({ row: 1, visible: true });
  });

  it("hides a caret outside an explicit horizontal viewport", () => {
    const value = "abcdef";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 4, 1), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: 0,
          viewport: { leftColumn: 2, topLine: 0 },
        },
        viewport: { columns: 4, rows: 1 },
      }),
    );
    expect(result.frame.cursor).toBeNull();

    const rightEdge = requireResult(
      renderScene(withFixedMultilineInput(value, 4, 1), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: value.length,
          viewport: { leftColumn: 2, topLine: 0 },
        },
        viewport: { columns: 4, rows: 1 },
      }),
    );
    expect(rightEdge.frame.cursor).toBeNull();

    const blankLine = requireResult(
      renderScene(withFixedMultilineInput("\n", 4, 1), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: 0,
          viewport: { leftColumn: 1, topLine: 0 },
        },
        viewport: { columns: 4, rows: 1 },
      }),
    );
    expect(blankLine.frame.cursor).toBeNull();
  });

  it("hides explicit carets outside clipped wide-grapheme coverage", () => {
    const value = "a界b";
    const beforeWindow = requireResult(
      renderScene(withFixedMultilineInput(value, 3, 1), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: 0,
          viewport: { leftColumn: 1, topLine: 0 },
        },
        viewport: { columns: 3, rows: 1 },
      }),
    );
    expect(beforeWindow.frame.spans.map((span) => span.text).join("")).toBe("界b");
    expect(beforeWindow.frame.cursor).toBeNull();

    const afterWindow = requireResult(
      renderScene(withFixedMultilineInput(value, 3, 1), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: value.length,
          viewport: { leftColumn: 0, topLine: 0 },
        },
        viewport: { columns: 3, rows: 1 },
      }),
    );
    expect(afterWindow.frame.spans.map((span) => span.text).join("")).toBe("a界");
    expect(afterWindow.frame.cursor).toBeNull();
  });

  it("paints a focused editor selection with the theme selection style", () => {
    const value = "a界b";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 8, 1), {
        focusedNodeId: "14",
        inputSelection: { cursor: value.length, selectionEnd: 3, selectionStart: 1 },
        viewport: { columns: 8, rows: 1 },
      }),
    );

    const source = sourceSpans(result).toSorted(compareFrameSpans);
    expect(source.map((span) => span.text)).toEqual(["a", "界", "b"]);
    const selectedStyleIds = new Set(
      source.filter((span) => span.sourceStart >= 1).map((span) => span.styleId),
    );
    const selectedStyles = result.frame.styles.filter((style) => selectedStyleIds.has(style.id));
    expect(selectedStyles).toHaveLength(1);
    expect(selectedStyles[0]).toMatchObject({ background: "blue" });
    expect(result.frame.styles.find((style) => style.id === source[0]?.styleId)).toMatchObject({
      background: "default",
    });
  });

  it("keeps a grapheme selection visible when terminal colors are unavailable", () => {
    const value = "prefix\nx界e\u0301z";
    const selectionStart = "prefix\nx".length;
    const selectionEnd = selectionStart + "界e\u0301".length;
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 4, 1), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: selectionStart,
          selectionEnd,
          selectionStart,
          viewport: { leftColumn: 0, topLine: 1 },
        },
        styleEnvironment: { noColor: true },
        viewport: { columns: 4, rows: 1 },
      }),
    );

    const source = sourceSpans(result).toSorted(compareFrameSpans);
    expect(source.map((span) => [span.text, span.sourceStart, span.sourceEnd])).toEqual([
      ["x", 7, 8],
      ["界", 8, 9],
      ["e\u0301", 9, 11],
    ]);
    const selected = source.slice(1);
    expect(selected.map((span) => span.text)).toEqual(["界", "e\u0301"]);
    expect(new Set(selected.map((span) => span.styleId))).toHaveLength(1);
    const selectedStyleId = selected[0]?.styleId;
    expect(result.frame.styles.find((style) => style.id === selectedStyleId)).toMatchObject({
      attributes: ["inverse"],
      background: "default",
      foreground: "default",
    });
    expect(result.frame.cursor).toMatchObject({ column: 1, row: 0, visible: true });
  });

  it("keeps visible selection paint when the active caret is outside the editor window", () => {
    const value = "first\nsecond\nthird";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 8, 1), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: 0,
          selectionEnd: value.length,
          selectionStart: 0,
          viewport: { leftColumn: 0, topLine: 1 },
        },
        viewport: { columns: 8, rows: 1 },
      }),
    );

    const source = sourceSpans(result);
    expect(source.map((span) => span.text).join("")).toBe("second");
    expect(new Set(source.map((span) => span.styleId))).toHaveLength(1);
    expect(result.frame.styles.find((style) => style.id === source[0]?.styleId)).toMatchObject({
      background: "blue",
    });
    expect(result.frame.cursor).toBeNull();
  });

  it.each([
    ["\r\n", 2],
    ["\r", 1],
    ["\u0085", 1],
    ["\u2028", 1],
    ["\u2029", 1],
    ["\u000b", 1],
    ["\u000c", 1],
  ] as const)("keeps multiline selection offsets aligned after %j", (lineBreak, length) => {
    const value = `one${lineBreak}two`;
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 8, 2), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: 3 + length,
          selectionEnd: 3 + length,
          selectionStart: 0,
          viewport: { leftColumn: 0, topLine: 0 },
        },
        viewport: { columns: 8, rows: 2 },
      }),
    );

    const source = sourceSpans(result);
    expect(source.map((span) => span.text).join("")).toBe("onetwo");
    expect(source.slice(0, 3).every((span) => span.styleId === source[0]?.styleId)).toBe(true);
    expect(result.frame.styles.find((style) => style.id === source[0]?.styleId)).toMatchObject({
      background: "blue",
    });
    expect(result.frame.cursor).toMatchObject({ column: 0, row: 1, visible: true });
  });

  it("paints a reverse multiline selection in the explicit editor viewport", () => {
    const value = "one\nsecond\nthird";
    const selectionStart = "one\n".length;
    const selectionEnd = selectionStart + "second".length;
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 8, 3), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: selectionStart,
          selectionEnd,
          selectionStart,
          viewport: { leftColumn: 0, topLine: 0 },
        },
        styleEnvironment: { noColor: true },
        viewport: { columns: 8, rows: 3 },
      }),
    );

    const source = sourceSpans(result).toSorted(compareFrameSpans);
    const selected = source.slice(3, 9);
    expect(source.map((span) => span.text).join("")).toBe("onesecondthird");
    expect(selected.map((span) => span.text).join("")).toBe("second");
    expect(new Set(selected.map((span) => span.styleId))).toHaveLength(1);
    expect(result.frame.styles.find((style) => style.id === selected[0]?.styleId)).toMatchObject({
      attributes: ["inverse"],
      background: "default",
      foreground: "default",
    });
    expect(result.frame.cursor).toMatchObject({ column: 0, row: 1, visible: true });
  });

  it("keeps monochrome selection distinct when every emphasis marker is authored", () => {
    const base = withFixedMultilineInput("ab", 4, 1);
    const styled = withInputPaint(base, {
      ...basePaint,
      emphasis: ["bold", "dim", "inverse", "italic", "underline"],
    });
    const result = requireResult(
      renderScene(styled, {
        focusedNodeId: "14",
        inputSelection: { cursor: 2, selectionEnd: 2, selectionStart: 1 },
        styleEnvironment: { noColor: true },
        viewport: { columns: 4, rows: 1 },
      }),
    );

    const source = sourceSpans(result).toSorted(compareFrameSpans);
    const normalStyle = result.frame.styles.find((style) => style.id === source[0]?.styleId);
    const selectedStyle = result.frame.styles.find((style) => style.id === source[1]?.styleId);
    expect(normalStyle).toBeDefined();
    expect(selectedStyle).toBeDefined();
    expect(selectedStyle).not.toEqual(normalStyle);
    expect(selectedStyle).toMatchObject({ background: "default", foreground: "default" });
    expect(selectedStyle?.attributes).not.toEqual(normalStyle?.attributes);
  });

  it("marks an explicitly visible selected blank editor line", () => {
    const value = "first\n\nthird";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 8, 3), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: "first\n\n".length,
          selectionEnd: "first\n\n".length,
          selectionStart: 0,
          viewport: { leftColumn: 0, topLine: 0 },
        },
        viewport: { columns: 8, rows: 3 },
      }),
    );

    const selectedStyles = result.frame.styles.filter((style) => style.background === "blue");
    expect(selectedStyles).toHaveLength(1);
    expect(result.frame.spans).toContainEqual(
      expect.objectContaining({
        row: 1,
        startColumn: 0,
        styleId: selectedStyles[0]?.id,
        text: "        ",
        width: 8,
      }),
    );
  });

  it("marks a selected blank editor line in the implicit caret viewport", () => {
    const value = "first\n\nthird";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 8, 3), {
        focusedNodeId: "14",
        inputSelection: {
          cursor: "first\n\n".length,
          selectionEnd: "first\n\n".length,
          selectionStart: 0,
        },
        viewport: { columns: 8, rows: 3 },
      }),
    );

    const selectedStyles = result.frame.styles.filter((style) => style.background === "blue");
    expect(selectedStyles).toHaveLength(1);
    expect(result.frame.spans).toContainEqual(
      expect.objectContaining({
        row: 1,
        startColumn: 0,
        styleId: selectedStyles[0]?.id,
        text: "        ",
        width: 8,
      }),
    );
  });

  it("reveals a blank line after a wrapped predecessor", () => {
    const value = "abcdefgh\n\nthird";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 4, 2), {
        focusedNodeId: "14",
        inputSelection: { cursor: "abcdefgh\n".length },
        viewport: { columns: 4, rows: 2 },
      }),
    );

    expect(
      sourceSpans(result)
        .map((span) => span.text)
        .join(""),
    ).toBe("third");
    expect(result.frame.cursor).toMatchObject({ column: 0, row: 0, visible: true });
  });

  it("keeps the caret on the final blank line after repeated hard breaks", () => {
    const value = "first\n\n";
    const result = requireResult(
      renderScene(withFixedMultilineInput(value, 10, 2), {
        focusedNodeId: "14",
        inputSelection: { cursor: value.length },
        viewport: { columns: 10, rows: 2 },
      }),
    );
    expect(sourceSpans(result)).toHaveLength(0);
    expect(result.frame.cursor).toMatchObject({ row: 1, column: 0, visible: true });
  });

  it("windows a clipped single-line input against its visible width", () => {
    const result = requireResult(
      renderScene(withInput("abcdef", 20), {
        focusedNodeId: "14",
        inputSelection: { cursor: 6 },
        viewport: { columns: 4, rows: 2 },
      }),
    );

    expect(result.frame.cursor).toMatchObject({ column: 3, row: 0 });
    expect(result.frame.spans.map((span) => span.text).join("")).toBe("def");
  });

  it("clips a fixed-width input from its logical origin inside a scroll area", () => {
    const result = requireResult(
      renderScene(withScrolledInput(2, "abcdef"), {
        focusedNodeId: "14",
        inputSelection: { cursor: 6 },
        viewport: { columns: 4, rows: 2 },
      }),
    );

    expect(requirePlacement(result, "14")).toMatchObject({
      clippedRect: { height: 1, width: 4, x: 0, y: 0 },
      rect: { height: 1, width: 6, x: -2, y: 0 },
    });
    expect(result.frame.spans.map((span) => [span.text, span.startColumn])).toEqual([
      ["d", 0],
      ["e", 1],
      ["f", 2],
    ]);
    expect(result.frame.cursor).toMatchObject({ column: 3, row: 0 });
  });

  it("does not clamp a single-line caret from a clipped input prefix", () => {
    const result = requireResult(
      renderScene(withScrolledInput(2, "abcdef"), {
        focusedNodeId: "14",
        inputSelection: { cursor: 0 },
        viewport: { columns: 4, rows: 2 },
      }),
    );

    expect(sourceSpans(result).map((span) => span.text)).toEqual(["c", "d", "e", "f"]);
    expect(result.frame.cursor).toBeNull();
  });

  it("preserves multiline input rows when a scroll area clips its top edge", () => {
    const value = "a\nb\nc";
    const result = requireResult(
      renderScene(withScrolledInput(0, value, 1, true), {
        focusedNodeId: "14",
        inputSelection: { cursor: value.length, viewport: { leftColumn: 0, topLine: 0 } },
        viewport: { columns: 4, rows: 2 },
      }),
    );

    expect(requirePlacement(result, "14")).toMatchObject({
      clippedRect: { height: 2, width: 4, x: 0, y: 0 },
      rect: { height: 3, width: 6, x: 0, y: -1 },
    });
    expect(sourceSpans(result).map((span) => [span.text, span.row])).toEqual([
      ["b", 0],
      ["c", 1],
    ]);
    expect(result.frame.cursor).toMatchObject({ column: 1, row: 1, visible: true });
  });

  it("does not clamp an offscreen multiline caret onto a scrolled row", () => {
    const value = "a\nb\nc";
    const result = requireResult(
      renderScene(withScrolledInput(0, value, 1, true), {
        focusedNodeId: "14",
        inputSelection: { cursor: 0, viewport: { leftColumn: 0, topLine: 0 } },
        viewport: { columns: 4, rows: 2 },
      }),
    );

    expect(sourceSpans(result).map((span) => [span.text, span.row])).toEqual([
      ["b", 0],
      ["c", 1],
    ]);
    expect(result.frame.cursor).toBeNull();
  });

  it("does not clamp an implicitly positioned caret onto a clipped editor row", () => {
    const value = "a\nb\nc";
    const result = requireResult(
      renderScene(withScrolledInput(0, value, 1, true), {
        focusedNodeId: "14",
        inputSelection: { cursor: 0 },
        viewport: { columns: 4, rows: 2 },
      }),
    );

    expect(sourceSpans(result).map((span) => [span.text, span.row])).toEqual([
      ["b", 0],
      ["c", 1],
    ]);
    expect(result.frame.cursor).toBeNull();
  });

  it.each([20, 40, 80, 120])(
    "keeps modal action context and revisions aligned at %d columns",
    (columns) => {
      const result = requireResult(
        renderScene(withModalAction(), {
          focusedNodeId: "30",
          frameId: 900n,
          sceneRevision: 77n,
          viewport: { columns, rows: 4 },
        }),
      );
      const modalPlacement = requirePlacement(result, "30");
      const modalRegion = result.hitRegions.find((region) => region.targetId === 30n);
      const modalTarget = result.targets.find((target) => target.nodeId === 30n);
      const command = result.bindings.find((binding) => binding.id === "modal.confirm");
      const commandTarget = result.commandTargets.find(
        (target) => target.semanticCommandId === "modal.confirm",
      );
      const semanticNode = result.accessibility.nodes.find((node) => node.id === "30");

      expect(result.frame.frameId).toBe("900");
      expect(result.frame.sceneRevision).toBe("77");
      expect(result.accessibility.revision).toBe("77");
      expect(result.focusOrder).toEqual([30n]);
      expect(result.focusScopes).toEqual([
        { id: "root", nodeIds: [] },
        { id: "modal", modal: true, nodeIds: [30n], parentId: "root" },
      ]);
      expect(command).toMatchObject({
        contextDomain: "modal.confirm",
        id: "modal.confirm",
        source: "modal-scope",
        targetId: 30n,
      });
      expect(command?.keyboardRoutes).toEqual([{ keys: [{ key: "Enter" }] }]);
      expect(command?.pointerRoutes).toEqual([{ button: "primary", gesture: "activate" }]);
      expect(commandTarget).toMatchObject({ actionId: 44n, nodeId: 30n });
      expect(modalTarget).toMatchObject({
        disabled: false,
        focusable: true,
        layer: "modal",
        nodeId: 30n,
        visible: true,
      });
      expect(modalRegion).toMatchObject({
        clipRect: {
          column: modalPlacement.clippedRect?.x,
          height: modalPlacement.clippedRect?.height,
          row: modalPlacement.clippedRect?.y,
          width: modalPlacement.clippedRect?.width,
        },
        layer: "modal",
        ownerId: 30n,
        targetId: 30n,
      });
      expect(semanticNode).toMatchObject({
        bounds: {
          column: modalPlacement.clippedRect?.x,
          height: modalPlacement.clippedRect?.height,
          row: modalPlacement.clippedRect?.y,
          width: modalPlacement.clippedRect?.width,
        },
        id: "30",
      });

      const hitTester = new HitTester();
      expect(hitTester.replace(result.hitRegions)).toEqual({ ok: true, value: true });
      expect(hitTester.hitTest(1, 1)).toMatchObject({
        ok: true,
        value: { layer: "modal", ownerId: 30n, targetId: 30n },
      });
    },
  );

  it("keeps frame and accessibility revisions identical when overridden", () => {
    const result = requireResult(
      renderScene(scene, {
        frameId: 9n,
        sceneRevision: 7n,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(result.frame.frameId).toBe("9");
    expect(result.frame.sceneRevision).toBe("7");
    expect(result.accessibility.revision).toBe("7");
  });

  it("paints a modal surface above content at the same legal cell coordinates", () => {
    const result = requireResult(
      renderScene(withModalSurface(), { viewport: { columns: 20, rows: 4 } }),
    );
    expect(result.frame.spans.find((span) => span.text === "M")?.semanticOwner).not.toBe("0");
    expect(result.hitRegions.find((region) => region.targetId === 20n)?.layer).toBe("modal");
    expect(
      result.layout.placements.find((placement) => placement.id === "20")?.clippedRect,
    ).toEqual({
      height: 4,
      width: 20,
      x: 0,
      y: 0,
    });
  });

  it("anchors nested overlays outside ordinary tracks and emits a valid modal frame", () => {
    const result = requireResult(
      renderScene(withNestedModal(), { viewport: { columns: 20, rows: 4 } }),
    );
    expect(result.frame.cells).toHaveLength(80);
    expect(result.layout.placements.find((placement) => placement.id === "11")?.rect).toEqual({
      height: 4,
      width: 8,
      x: 0,
      y: 0,
    });
    expect(result.layout.placements.find((placement) => placement.id === "12")?.rect.x).toBe(8);
    const modalPlacement = result.layout.placements.find((placement) => placement.id === "30");
    expect(modalPlacement?.isOverlay).toBe(true);
    expect(modalPlacement?.rect).toEqual({ height: 2, width: 12, x: 0, y: 0 });
    expect(modalPlacement?.zIndex).toBeGreaterThan(0);
    expect(result.frame.spans.some((span) => span.text === "M")).toBe(true);
    const contentSpans = result.frame.spans.filter((span) => span.text === "c");
    expect(contentSpans.every((span) => span.startColumn >= 12)).toBe(true);
  });

  it("lets a later same-layer background cover an earlier overlay", () => {
    const result = requireResult(
      renderScene(withSameLayerBackground(), { viewport: { columns: 20, rows: 4 } }),
    );
    expect(result.frame.spans.some((span) => span.text === "M")).toBe(false);
    const redStyleIds = result.frame.styles
      .filter((style) => style.background === "red")
      .map((style) => style.id);
    expect(redStyleIds).toHaveLength(1);
    const redSpans = result.frame.spans.filter((span) => redStyleIds.includes(span.styleId));
    expect(redSpans).toHaveLength(2);
    expect(redSpans.map((span) => span.text.trim())).toEqual(["", ""]);
    expect(redSpans.map((span) => span.width)).toEqual([12, 12]);
  });

  it("returns a contract failure for a scene that is not admitted", () => {
    const invalidScene = structuredClone(scene);
    Object.defineProperty(invalidScene, "spec", {
      enumerable: true,
      value: { contractId: "sytui.core", revision: "0.2" },
    });
    const result = renderScene(invalidScene, { viewport: { columns: 20, rows: 4 } });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_SCHEMA_VALIDATION_FAILED",
        contractId: "sytui.core",
        contractRevision: SYTUI_CORE_REVISION,
      },
    });
  });
});
