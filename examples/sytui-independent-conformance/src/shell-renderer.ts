import {
  openAccessibilityView,
  renderScene as renderCoreScene,
  type AccessibilityView,
  type CellFrameCursorInput,
  type SceneRenderResult,
} from "@sytui/core";
import { projectElement } from "@sytui/jsx";
import type { AccessibilitySnapshot, ContractResult, SceneSnapshot } from "@sytui/spec";

import type { ShellSnapshot, ShellTarget } from "./shell.js";
import { authoredShell } from "./shell-view.js";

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
  readonly focusScopes: SceneRenderResult["focusScopes"];
  readonly hitRegions: SceneRenderResult["hitRegions"];
  readonly accessibility: AccessibilitySnapshot;
  readonly accessibilityView: AccessibilityView;
  readonly variants: Readonly<Record<string, string>>;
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
  const firstRender = renderCoreScene(projected.value, {
    focusedNodeId: state.focusedNodeId,
    viewport,
  });
  if (!firstRender.ok) return firstRender;
  const cursor = inputCursor(projected.value, firstRender.value, state.focusedNodeId);
  const rendered =
    cursor === null
      ? firstRender
      : renderCoreScene(projected.value, {
          cursor,
          focusedNodeId: state.focusedNodeId,
          viewport,
        });
  if (!rendered.ok) return rendered;
  const targets = targetMap(projected.value);
  if (!targets.ok) return targets;
  const accessibilityView = openAccessibilityView(rendered.value.accessibility, {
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
        rendered.value.focusOrder.map((nodeId) => nodeId.toString(10)),
      ),
      focusScopes: rendered.value.focusScopes,
      hitRegions: rendered.value.hitRegions,
      accessibility: rendered.value.accessibility,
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

function inputCursor(
  scene: SceneSnapshot,
  rendered: SceneRenderResult,
  focusedNodeId: string | null,
): CellFrameCursorInput | null {
  if (focusedNodeId === null) return null;
  const node = scene.nodes.find((candidate) => candidate.id === focusedNodeId);
  if (node?.props.kind !== "input") return null;
  const placement = rendered.layout.placements.find((candidate) => candidate.id === node.id);
  if (placement === undefined || placement.rect.width < 1 || placement.rect.height < 1) return null;
  const value = typeof node.props.value === "string" ? node.props.value : "";
  const offset = Math.min(Array.from(value).length, placement.rect.width - 1);
  return Object.freeze({
    column: placement.rect.x + offset,
    row: placement.rect.y,
    shape: "bar",
    visible: true,
  });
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
