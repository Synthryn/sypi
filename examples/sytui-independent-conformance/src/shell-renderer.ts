import {
  createAccessibilitySnapshot,
  openAccessibilityView,
  renderScene as renderCoreScene,
  type AccessibilitySourceNode,
  type AccessibilityView,
  type SceneRenderResult,
} from "@sytui/core";
import { Overlay, projectElement, type UIActionBinding, type UIElement } from "@sytui/jsx";
import { Button, Focusable, Input, Navbar, Panel, Sidebar, Stack, Text } from "@sytui/ui";
import type { AccessibilitySnapshot, ContractResult, SceneSnapshot } from "@sytui/spec";

import type { ShellSnapshot, ShellTarget } from "./shell.js";

const DEFAULT_LAYOUT = Object.freeze({
  direction: "column" as const,
  width: Object.freeze({ kind: "fraction" as const, weight: 1 }),
  height: Object.freeze({ kind: "fraction" as const, weight: 1 }),
  overflow: "clip" as const,
});

const TARGET_NAMES: Readonly<Record<ShellTarget, string>> = Object.freeze({
  navbar: "navigation",
  sidebar: "explorer",
  tabs: "views",
  search: "filter jobs",
  jobs: "jobs",
  dialog: "run details",
});

export interface ShellRender {
  readonly kind: "sytui-shell";
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly mode: "stacked" | "split";
  readonly lines: readonly string[];
  readonly scene: SceneSnapshot;
  readonly frame: SceneRenderResult["frame"];
  readonly layout: SceneRenderResult["layout"];
  readonly targets: Readonly<Record<ShellTarget, string>>;
  readonly focusableNodeIds: readonly string[];
  readonly hitRegions: readonly ShellHitRegion[];
  readonly accessibility: AccessibilitySnapshot;
  readonly accessibilityView: AccessibilityView;
  readonly variants: Readonly<Record<string, string>>;
}

export interface ShellHitRegion {
  readonly targetId: string;
  readonly ownerId: string;
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
  readonly layer: "chrome" | "content" | "modal";
  readonly paintOrder: number;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly disabled: boolean;
}

export function renderShell(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  state: ShellSnapshot,
): ContractResult<ShellRender> {
  if (!isViewport(viewport)) return invalidViewport(viewport);
  const element = authoredShell(state, viewport);
  const projected = projectElement(element, {
    baseRevision: null,
    revision: state.revision,
    sessionGeneration: 1n,
    viewport,
  });
  if (!projected.ok) return projected;
  const rendered = renderCoreScene(projected.value, { viewport });
  if (!rendered.ok) return rendered;
  const targets = targetMap(projected.value);
  if (!targets.ok) return targets;
  const accessibility = accessibilityFor(projected.value, state, targets.value);
  if (!accessibility.ok) return accessibility;
  const accessibilityView = openAccessibilityView(accessibility.value, {
    includeDescriptions: true,
  });
  if (!accessibilityView.ok) return accessibilityView;
  const mode = viewport.columns < 40 ? "stacked" : "split";
  return {
    ok: true,
    value: Object.freeze({
      kind: "sytui-shell",
      viewport: Object.freeze({ ...viewport }),
      mode,
      lines: Object.freeze(frameLines(rendered.value.frame)),
      scene: projected.value,
      frame: rendered.value.frame,
      layout: rendered.value.layout,
      targets: targets.value,
      focusableNodeIds: Object.freeze(
        projected.value.nodes
          .filter((node) => node.style.interaction.focusable)
          .map((node) => node.id),
      ),
      hitRegions: Object.freeze(hitRegions(projected.value, rendered.value)),
      accessibility: accessibility.value,
      accessibilityView: accessibilityView.value,
      variants: Object.freeze({
        navbar: mode === "split" ? "navbar" : "command-strip",
        sidebar: mode === "split" ? "sidebar" : "drawer",
        panel: mode === "split" ? "panel" : "stacked-panel",
        dialog: mode === "split" ? "dialog" : "sheet",
      }),
    }),
  };
}

function authoredShell(
  state: ShellSnapshot,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  const narrow = viewport.columns < 40;
  const sidebarWidth = narrow
    ? viewport.columns
    : Math.max(10, Math.floor(viewport.columns * 0.24));
  const contentDirection = narrow ? "column" : "row";
  const rootStyle = { layout: DEFAULT_LAYOUT };
  return Stack({
    id: "shell-root",
    style: rootStyle,
    direction: "column",
    children: [
      Navbar({
        id: "navigation",
        label: "navigation",
        style: { layout: { ...DEFAULT_LAYOUT, direction: "row", height: cells(2) } },
        bindings: navigationBindings(),
        children: [
          Text({ text: narrow ? "sytui" : "sytui workspace", tone: "accent" }),
          Button({
            id: "open-run",
            label: "open run",
            commandId: "shell.dialog.open",
            bindings: bindings("shell.dialog.open", ["Enter"], true),
            children: Text({ text: "run" }),
          }),
        ],
      }),
      Stack({
        id: "content",
        direction: contentDirection,
        style: { layout: { ...DEFAULT_LAYOUT, direction: contentDirection, height: fraction(1) } },
        children: [
          Sidebar({
            id: "explorer",
            label: "explorer",
            width: sidebarWidth,
            bindings: sidebarBindings(),
            children: [
              Text({ text: narrow ? "files" : "explorer", tone: "muted" }),
              Text({
                text: `> ${state.sidebarIndex === 0 ? "workspace" : state.sidebarIndex === 1 ? "components" : "docs"}`,
              }),
              Text({ text: "  components" }),
              Text({ text: "  docs" }),
            ],
          }),
          Panel({
            id: "workspace",
            label: "workspace",
            style: { layout: { ...DEFAULT_LAYOUT, height: fraction(1), width: fraction(1) } },
            children: [
              Text({ text: narrow ? "overview" : "workspace overview", tone: "accent" }),
              Focusable({
                id: "views",
                label: "views",
                role: "tablist",
                bindings: tabBindings(),
                children: Text({
                  text: `tabs: ${state.tabIndex === 0 ? "summary" : state.tabIndex === 1 ? "activity" : "output"}`,
                }),
              }),
              Input({
                id: "filter",
                label: "filter jobs",
                value: state.searchValue,
                placeholder: narrow ? "filter" : "filter jobs",
                bindings: bindings("shell.search.focus", ["/"], true),
              }),
              Focusable({
                id: "jobs",
                label: "jobs",
                role: "grid",
                bindings: jobBindings(),
                children: Text({
                  text: `jobs: build ready | tests running | release queued | offset ${state.jobOffset}`,
                }),
              }),
              Text({
                text: narrow ? "recent files" : "recent files: README.md PLAN.md DECISIONS.md",
              }),
              Text({ text: "throughput: ..-^^" }),
              Overlay({
                id: "run-details",
                layer: "modal",
                style: {
                  layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: fraction(1) },
                  interaction: {
                    disabled: !state.dialogOpen,
                    focusable: true,
                    pointerEvents: "auto",
                  },
                },
                semantics: {
                  role: "dialog",
                  name: "run details",
                  state: { disabled: !state.dialogOpen },
                },
                bindings: bindings("shell.dialog.close", ["Escape"], true, !state.dialogOpen),
                children: Text({
                  text: state.dialogOpen
                    ? `run details: ${state.modalValue || "type a note"} (confirm / escape)`
                    : "",
                }),
              }),
            ],
          }),
        ],
      }),
    ],
  });
}

function navigationBindings() {
  return [
    ...bindings("shell.nav.next", ["ArrowRight"], false),
    ...bindings("shell.nav.previous", ["ArrowLeft"], false),
    ...bindings("shell.dialog.open", ["Enter"], true),
  ];
}

function sidebarBindings() {
  return [
    ...bindings("shell.sidebar.next", ["ArrowDown"], false),
    ...bindings("shell.sidebar.previous", ["ArrowUp"], false),
    ...bindings("shell.sidebar.activate", ["Space"], true),
  ];
}

function tabBindings() {
  return [
    ...bindings("shell.tabs.next", ["Tab"], false),
    ...bindings("shell.tabs.previous", ["Backtab"], false),
  ];
}

function jobBindings() {
  return [
    ...bindings("shell.jobs.next", ["PageDown"], false),
    ...bindings("shell.jobs.previous", ["PageUp"], false),
    ...bindings("shell.jobs.activate", ["."], true),
  ];
}

function bindings(
  commandId: string,
  keys: readonly string[],
  pointer: boolean,
  disabled = false,
): readonly UIActionBinding[] {
  return [
    {
      actionId: `${commandId}:action`,
      commandId,
      title: commandId,
      disabled,
      keyboardRoutes: [{ keys }],
      pointerRoutes: pointer ? [{ gesture: "activate", button: "primary" as const }] : [],
    },
  ];
}

function cells(value: number) {
  return { kind: "cells" as const, value: Math.max(0, Math.floor(value)) };
}

function fraction(weight: number) {
  return { kind: "fraction" as const, weight };
}

function targetMap(scene: SceneSnapshot): ContractResult<Readonly<Record<ShellTarget, string>>> {
  const result = {} as Record<ShellTarget, string>;
  for (const target of Object.keys(TARGET_NAMES) as ShellTarget[]) {
    const wanted = TARGET_NAMES[target];
    const node = scene.nodes.find((candidate) => candidate.semantics?.name === wanted);
    if (node === undefined) return invalidTarget(target);
    result[target] = node.id;
  }
  return { ok: true, value: Object.freeze(result) };
}

function accessibilityFor(
  scene: SceneSnapshot,
  state: ShellSnapshot,
  targets: Readonly<Record<ShellTarget, string>>,
) {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) parents.set(child, node.id);
  }
  const sources: AccessibilitySourceNode[] = [];
  for (const node of scene.nodes) {
    const semantics = node.semantics;
    if (semantics === null) continue;
    sources.push({
      id: BigInt(node.id),
      parentId: parents.has(node.id) ? BigInt(parents.get(node.id) ?? "0") : null,
      role: semantics.role,
      name: semantics.name,
      description: semantics.description,
      value: semantics.value,
      text: semantics.name,
      state: semantics.state,
      actions: node.bindings.length > 0 ? ["focus", "activate"] : [],
      sensitive: semantics.sensitive,
      live: semantics.live,
    });
  }
  return createAccessibilitySnapshot({
    sessionGeneration: 1n,
    revision: state.revision,
    focusedNodeId: BigInt(targets[state.target]),
    nodes: sources,
  });
}

function hitRegions(scene: SceneSnapshot, rendered: SceneRenderResult): readonly ShellHitRegion[] {
  const regions: ShellHitRegion[] = [];
  for (const node of scene.nodes) {
    if (node.bindings.length === 0) continue;
    const placement = rendered.layout.placements.find((candidate) => candidate.id === node.id);
    if (placement === undefined || placement.rect.width < 1 || placement.rect.height < 1) continue;
    regions.push({
      targetId: node.id,
      ownerId: node.id,
      column: placement.rect.x,
      row: placement.rect.y,
      width: placement.rect.width,
      height: placement.rect.height,
      layer: node.props.kind === "overlay" ? "modal" : "content",
      paintOrder: placement.sourceOrder,
      visible: placement.visible,
      pointerEvents: node.style.interaction.pointerEvents,
      disabled: node.style.interaction.disabled,
    });
  }
  return regions;
}

function frameLines(frame: SceneRenderResult["frame"]): readonly string[] {
  const spans = new Map(frame.spans.map((span) => [span.id, span.text] as const));
  return Array.from({ length: frame.rows }, (_, row) => {
    let line = "";
    for (let column = 0; column < frame.columns; column += 1) {
      const cell = frame.cells[row * frame.columns + column];
      if (cell === undefined || cell.kind === "empty" || cell.kind === "continuation") {
        line += " ";
      } else {
        line += spans.get(cell.spanId) ?? "";
      }
    }
    return line.replace(/\s+$/u, "");
  });
}

function invalidViewport(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): ContractResult<never> {
  return {
    ok: false,
    error: {
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      severity: "error",
      retryability: "after-correction",
      terminalOutcome: "rejected",
      contractId: "sytui.core",
      contractRevision: "0.2",
      instanceId: null,
      generation: null,
      correlationId: null,
      traceId: null,
      cause: null,
      expected: ["a positive terminal viewport"],
      received: [`${viewport.columns}x${viewport.rows}`],
      remedy: "render with positive columns and rows within the terminal limit",
    },
  };
}

function invalidTarget(target: ShellTarget): ContractResult<never> {
  return {
    ok: false,
    error: {
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      severity: "error",
      retryability: "after-correction",
      terminalOutcome: "rejected",
      contractId: "sytui.core",
      contractRevision: "0.2",
      instanceId: null,
      generation: null,
      correlationId: null,
      traceId: null,
      cause: null,
      expected: ["a projected target semantic node"],
      received: [target],
      remedy: "author the target as a named semantic node before dispatching input",
    },
  };
}

function isViewport(value: Readonly<{ readonly columns: number; readonly rows: number }>): boolean {
  return (
    Number.isSafeInteger(value.columns) &&
    Number.isSafeInteger(value.rows) &&
    value.columns >= 1 &&
    value.rows >= 1 &&
    value.columns <= 32_768 &&
    value.rows <= 32_768
  );
}
