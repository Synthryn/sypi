import {
  openAccessibilityView,
  renderScene as renderCoreScene,
  segmentUnicode,
  type AccessibilityView,
  type CellFrameCursorInput,
  type CommandDefinition,
  type InteractionTarget,
  type SceneRenderResult,
  type StyleEnvironment,
} from "@sytui/core";
import { projectElement } from "@sytui/jsx";
import type { AccessibilitySnapshot, ContractResult, SceneSnapshot } from "@sytui/spec";
import type { InputInteractionArtifactSnapshot, InputInteractionParent } from "@sytui/host-node";

import type { ShellSnapshot, ShellTarget, ShellWidgetControllers } from "./shell.js";
import { authoredShell } from "./shell-view.js";

const TARGET_NAMES: Readonly<Record<ShellTarget, string>> = Object.freeze({
  navbar: "navigation",
  sidebar: "explorer",
  tabs: "views",
  search: "filter jobs",
  jobs: "jobs",
  dialog: "run details",
});
const SHELL_TARGETS: readonly ShellTarget[] = [
  "navbar",
  "sidebar",
  "tabs",
  "search",
  "jobs",
  "dialog",
];
const CLOSED_DIALOG_TARGET = "0";

export interface ShellRender {
  readonly kind: "sytui-shell";
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly mode: "stacked" | "split";
  readonly lines: readonly string[];
  readonly scene: SceneSnapshot;
  readonly frame: SceneRenderResult["frame"];
  readonly layout: SceneRenderResult["layout"];
  readonly styleEnvironment: SceneRenderResult["styleEnvironment"];
  readonly targets: Readonly<Record<ShellTarget, string>>;
  readonly focusableNodeIds: readonly string[];
  readonly focusScopes: SceneRenderResult["focusScopes"];
  readonly hitRegions: SceneRenderResult["hitRegions"];
  readonly accessibility: AccessibilitySnapshot;
  readonly accessibilityView: AccessibilityView;
  readonly variants: Readonly<Record<string, string>>;
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly commandTargets: readonly ShellCommandTarget[];
}

export interface ShellCommandTarget {
  readonly commandId: string;
  readonly nodeId: string;
  readonly actionId: string;
}

const FOCUS_TRAVERSAL_COMMANDS: Readonly<Record<string, "next" | "previous">> = Object.freeze({
  "shell.tabs.next": "next",
  "shell.tabs.previous": "previous",
});
const POINTER_ACTIONS = new Set([
  "shell.dialog.open",
  "shell.dialog.close",
  "shell.dialog.submit",
  "shell.dialog.close.button",
  "shell.dialog.submit.button",
  "shell.sidebar.activate",
  "shell.tabs.activate",
  "shell.search.focus",
  "shell.jobs.activate",
]);

export function renderShell(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  state: ShellSnapshot,
  widgets?: ShellWidgetControllers,
  styleEnvironment?: Readonly<StyleEnvironment>,
): ContractResult<ShellRender> {
  if (!isViewport(viewport)) return invalidViewport(viewport);
  const element = authoredShell(state, viewport, widgets);
  const projected = projectElement(element, {
    baseRevision: null,
    revision: state.revision,
    sessionGeneration: 1n,
    viewport,
  });
  if (!projected.ok) return projected;
  const firstRender = renderCoreScene(projected.value, {
    focusedNodeId: state.focusedNodeId,
    styleEnvironment,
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
          styleEnvironment,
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
  const interaction = buildInteractionPublication(
    projected.value,
    rendered.value,
    state.modalInvokerNodeId,
    targets.value,
  );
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
      styleEnvironment: rendered.value.styleEnvironment,
      targets: targets.value,
      focusableNodeIds: Object.freeze(
        interaction.artifacts.focusOrder.map((nodeId) => nodeId.toString(10)),
      ),
      focusScopes: interaction.artifacts.focusScopes,
      hitRegions: rendered.value.hitRegions,
      accessibility: rendered.value.accessibility,
      accessibilityView: accessibilityView.value,
      variants: Object.freeze({
        navbar: mode === "split" ? "navbar" : "command-strip",
        sidebar: mode === "split" ? "sidebar" : "drawer",
        panel: mode === "split" ? "panel" : "stacked-panel",
        dialog: mode === "split" ? "dialog" : "sheet",
      }),
      artifacts: interaction.artifacts,
      commandTargets: interaction.commandTargets,
    }),
  };
}

interface InteractionPublication {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly commandTargets: readonly ShellCommandTarget[];
}

function buildInteractionPublication(
  scene: SceneSnapshot,
  rendered: SceneRenderResult,
  modalInvokerNodeId: string | null,
  targets: Readonly<Record<ShellTarget, string>>,
): InteractionPublication {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const childId of node.children) parents.set(childId, node.id);
  }
  const modalNodeIds = new Set(
    rendered.focusScopes
      .find((scope) => scope.id === "modal" && scope.modal === true)
      ?.nodeIds.map((nodeId) => nodeId.toString(10)) ?? [],
  );
  const visibleNodeIds = visibleInteractionNodeIds(rendered);
  const widgetContainerIds = new Set([targets.sidebar, targets.tabs, targets.jobs]);
  const focusOrder = rendered.layout.placements
    .map((placement) => scene.nodes.find((node) => node.id === placement.id))
    .filter(
      (node): node is SceneSnapshot["nodes"][number] =>
        node !== undefined &&
        visibleNodeIds.has(node.id) &&
        isShellFocusableNode(node) &&
        !hasWidgetContainerAncestor(node.id, parents, widgetContainerIds) &&
        !isPassivePopover(node) &&
        !modalNodeIds.has(node.id),
    )
    .map((node) => BigInt(node.id));
  const focusScopes = rendered.focusScopes.map((scope) => {
    if (scope.id === "root") {
      return Object.freeze({ ...scope, nodeIds: Object.freeze([...focusOrder]) });
    }
    if (scope.id === "modal" && scope.modal === true) {
      return Object.freeze({
        ...scope,
        nodeIds: Object.freeze(
          scope.nodeIds.filter((nodeId) => visibleNodeIds.has(nodeId.toString(10))),
        ),
        ...(modalInvokerNodeId === null ? {} : { invokerId: BigInt(modalInvokerNodeId) }),
      });
    }
    return scope;
  });
  const interactionTargets: InteractionTarget[] = [];
  const parentRecords: InputInteractionParent[] = [];
  for (const node of scene.nodes) {
    const region = rendered.hitRegions.find((candidate) => candidate.targetId === BigInt(node.id));
    const parentId = parents.get(node.id);
    const nestedWidgetTarget = hasWidgetContainerAncestor(node.id, parents, widgetContainerIds);
    interactionTargets.push(
      Object.freeze({
        nodeId: BigInt(node.id),
        parentId: parentId === undefined ? null : BigInt(parentId),
        layer: region?.layer ?? (node.props.kind === "overlay" ? "modal" : "content"),
        visible: isVisibleHitRegion(region),
        pointerEvents: region?.pointerEvents ?? node.style.interaction.pointerEvents,
        focusable:
          isVisibleHitRegion(region) &&
          isShellFocusableNode(node) &&
          !nestedWidgetTarget &&
          !isPassivePopover(node),
        disabled: node.style.interaction.disabled,
      }),
    );
    parentRecords.push(
      Object.freeze({
        childId: BigInt(node.id),
        parentId: parentId === undefined ? null : BigInt(parentId),
      }),
    );
  }
  const bindings = buildSceneBindings(scene);
  const artifacts: InputInteractionArtifactSnapshot = Object.freeze({
    accessibility: rendered.accessibility,
    bindings: Object.freeze(bindings.bindings),
    focusOrder: Object.freeze([...focusOrder]),
    focusScopes: Object.freeze(focusScopes),
    hitRegions: rendered.hitRegions,
    parents: Object.freeze(parentRecords),
    sceneRevision: rendered.frame.sceneRevision,
    sessionGeneration: scene.sessionGeneration,
    targets: Object.freeze(interactionTargets),
  });
  return Object.freeze({
    artifacts,
    commandTargets: Object.freeze(bindings.commandTargets),
  });
}

function hasWidgetContainerAncestor(
  nodeId: string,
  parents: ReadonlyMap<string, string>,
  containers: ReadonlySet<string>,
): boolean {
  let parentId = parents.get(nodeId);
  while (parentId !== undefined) {
    if (containers.has(parentId)) return true;
    parentId = parents.get(parentId);
  }
  return false;
}

function isPassivePopover(node: SceneSnapshot["nodes"][number]): boolean {
  return node.props.kind === "overlay" && node.props.layer === "popover";
}

function visibleInteractionNodeIds(rendered: SceneRenderResult): ReadonlySet<string> {
  return new Set(
    rendered.hitRegions
      .filter((region) => isVisibleHitRegion(region))
      .map((region) => region.targetId.toString(10)),
  );
}

function isVisibleHitRegion(region: SceneRenderResult["hitRegions"][number] | undefined): boolean {
  return (
    region !== undefined &&
    region.visible &&
    region.rect.width > 0 &&
    region.rect.height > 0 &&
    (region.clipRect === null ||
      region.clipRect === undefined ||
      (region.clipRect.width > 0 && region.clipRect.height > 0))
  );
}

function buildSceneBindings(scene: SceneSnapshot): {
  readonly bindings: readonly CommandDefinition[];
  readonly commandTargets: readonly ShellCommandTarget[];
} {
  const bindings: CommandDefinition[] = [];
  const commandTargets: ShellCommandTarget[] = [];
  for (const node of scene.nodes) {
    const seen = new Set<string>();
    for (const [index, binding] of node.bindings.entries()) {
      if (
        binding.disabled ||
        node.style.interaction.disabled ||
        seen.has(binding.commandId) ||
        (binding.keyboardRoutes.length === 0 && binding.pointerRoutes.length === 0)
      ) {
        continue;
      }
      seen.add(binding.commandId);
      const hostCommandId = `sytui.${node.id}.${index}`;
      const pointerRoutes = isPointerAction(binding.commandId, binding)
        ? binding.pointerRoutes.map((route) => ({
            gesture: route.gesture,
            button: route.button ?? null,
          }))
        : [];
      const focusDirection = FOCUS_TRAVERSAL_COMMANDS[binding.commandId];
      const register = (
        commandId: string,
        targetId: bigint | undefined,
        keyboardRoutes: typeof binding.keyboardRoutes,
        routes: typeof pointerRoutes,
        source: "host-safety" | "modal-scope" | "focused-component",
      ): void => {
        bindings.push({
          id: commandId,
          title: binding.title,
          source,
          ...(targetId === undefined ? {} : { targetId }),
          keyboardRoutes: keyboardRoutes.map((route) => ({
            keys: route.keys.map((key) => ({ key: normalizeKey(key) })),
          })),
          pointerRoutes: routes,
        });
        commandTargets.push(
          Object.freeze({ commandId, nodeId: node.id, actionId: binding.commandId }),
        );
      };
      if (focusDirection !== undefined && binding.keyboardRoutes.length > 0) {
        register(`${hostCommandId}.keyboard`, undefined, binding.keyboardRoutes, [], "host-safety");
      }
      if (focusDirection === undefined || pointerRoutes.length > 0) {
        register(
          `${hostCommandId}.owner`,
          BigInt(node.id),
          focusDirection === undefined ? binding.keyboardRoutes : [],
          pointerRoutes,
          node.props.kind === "overlay" ? "modal-scope" : "focused-component",
        );
      }
    }
  }
  return Object.freeze({
    bindings: Object.freeze(bindings),
    commandTargets: Object.freeze(commandTargets),
  });
}

function isShellFocusableNode(node: SceneSnapshot["nodes"][number]): boolean {
  return (
    !node.style.interaction.disabled &&
    (node.style.interaction.focusable ||
      (node.props.kind !== "text" && node.bindings.some((binding) => !binding.disabled)))
  );
}

function isPointerAction(
  commandId: string,
  binding: SceneSnapshot["nodes"][number]["bindings"][number],
): boolean {
  if (POINTER_ACTIONS.has(commandId)) return true;
  return (
    /^shell\.(sidebar|tabs|jobs)\.select\.[0-2]$/u.test(commandId) &&
    binding.pointerRoutes.some(
      (route) =>
        route.gesture === "activate" && (route.button === null || route.button === "primary"),
    )
  );
}

function normalizeKey(key: string): string {
  const aliases: Readonly<Record<string, string>> = {
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "up",
    Backspace: "backspace",
    Backtab: "backtab",
    Delete: "delete",
    End: "end",
    Enter: "enter",
    Escape: "escape",
    Home: "home",
    Insert: "insert",
    PageDown: "pagedown",
    PageUp: "pageup",
    Space: "space",
    Tab: "tab",
  };
  return aliases[key] ?? key;
}

function targetMap(scene: SceneSnapshot): ContractResult<Readonly<Record<ShellTarget, string>>> {
  const result: Record<ShellTarget, string> = {
    navbar: "",
    sidebar: "",
    tabs: "",
    search: "",
    jobs: "",
    dialog: "",
  };
  for (const target of SHELL_TARGETS) {
    const wanted = TARGET_NAMES[target];
    const node = scene.nodes.find(
      (candidate) =>
        candidate.semantics?.name === wanted ||
        (target === "dialog" && candidate.id === "run-details"),
    );
    if (node === undefined) {
      if (target === "dialog") {
        let closedDialog: SceneSnapshot["nodes"][number] | undefined;
        for (let index = scene.nodes.length - 1; index >= 0; index -= 1) {
          const candidate = scene.nodes[index];
          if (candidate?.props.kind === "view" && candidate.children.length === 0) {
            closedDialog = candidate;
            break;
          }
        }
        result.dialog = closedDialog?.id ?? CLOSED_DIALOG_TARGET;
        continue;
      }
      return invalidTarget(target);
    }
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
  if (
    placement === undefined ||
    placement.clippedRect === null ||
    placement.clippedRect.width < 1 ||
    placement.clippedRect.height < 1
  ) {
    return null;
  }
  const value = typeof node.props.value === "string" ? node.props.value : "";
  const measured = segmentUnicode({ text: value });
  const cellWidth = measured.ok ? lastLineCellWidth(measured.value.clusters) : value.length;
  const visible = placement.clippedRect;
  const lastColumn = visible.x + visible.width - 1;
  const requestedColumn = Math.min(
    Math.max(visible.x, placement.rect.x + Math.max(0, cellWidth)),
    lastColumn,
  );
  const column = cursorColumn(rendered, visible.y, requestedColumn, visible.x, lastColumn);
  return Object.freeze({
    column,
    row: Math.min(Math.max(visible.y, placement.rect.y), visible.y + visible.height - 1),
    shape: "bar",
    visible: true,
  });
}

function cursorColumn(
  rendered: SceneRenderResult,
  row: number,
  requested: number,
  firstColumn: number,
  lastColumn: number,
): number {
  const bounded = Math.min(Math.max(firstColumn, requested), lastColumn);
  const cell = rendered.frame.cells[row * rendered.frame.columns + bounded];
  if (cell?.kind !== "continuation") return bounded;
  return Math.max(firstColumn, bounded - cell.headOffset);
}

function lastLineCellWidth(
  clusters: readonly Readonly<{ readonly kind: string; readonly width: number }>[],
): number {
  let width = 0;
  for (const cluster of clusters) {
    if (cluster.kind === "hard-break") width = 0;
    else width += cluster.width;
  }
  return width;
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
