import {
  DialogController,
  MenuController,
  TabsController,
  TextInputController,
  VirtualizationController,
  type ControllerError,
  type ControllerInput,
  type ControllerResult,
  type DialogSnapshot,
  type SelectionSnapshot,
  type TextInputSnapshot,
  type VirtualizationSnapshot,
} from "@sytui/controllers";
import {
  createMemoryHost,
  createRetainedHost,
  type MemoryHostResult,
  type MemoryHostState,
  type RetainedHostResult,
  type RetainedHostState,
} from "@sytui/core";
import { renderResponsiveSurface, type ResponsivePrimitiveInput } from "@sytui/primitives";
import {
  replayScenario,
  runDoctor,
  type ReplayResult,
  type ReplayTarget,
  type DoctorReport,
  type ScenarioRunnerResult,
} from "@sytui/testing";

import sceneFixture from "./fixtures/scene.json" with { type: "json" };
import scenarioFixture from "./fixtures/scenario.json" with { type: "json" };

export {
  createPublicDashboardConsumer,
  createPublicDashboardTerminalApp,
  type PublicDashboardConsumer,
  type PublicDashboardControllers,
  type PublicDashboardSnapshot,
  type PublicDashboardTerminalApp,
} from "./public-dashboard.ts";

const NAV_ITEMS = Object.freeze([
  { id: "home", label: "home" },
  { id: "runs", label: "runs" },
  { id: "settings", label: "settings" },
]);
const SIDEBAR_ITEMS = Object.freeze([
  { id: "sypi", label: "sypi" },
  { id: "sytui", label: "sytui" },
  { id: "docs", label: "docs" },
]);
const TAB_ITEMS = Object.freeze([
  { id: "overview", label: "overview" },
  { id: "activity", label: "activity" },
  { id: "output", label: "output" },
]);
const DATA_ROWS = Object.freeze([
  ["build", "ready", "12s"],
  ["tests", "running", "8s"],
  ["release", "queued", "--"],
  ["docs", "ready", "3s"],
  ["audit", "blocked", "--"],
]);

export type DashboardTarget = "nav" | "sidebar" | "tabs" | "dialog" | "search" | "data";

export interface DashboardSnapshot {
  readonly target: DashboardTarget;
  readonly nav: SelectionSnapshot;
  readonly sidebar: SelectionSnapshot;
  readonly tabs: SelectionSnapshot;
  readonly dialog: DialogSnapshot;
  readonly search: TextInputSnapshot;
  readonly data: VirtualizationSnapshot;
}

export interface DashboardDispatch {
  readonly target: DashboardTarget;
  readonly commandId: string;
  readonly changed: boolean;
  readonly activated: boolean;
  readonly snapshot:
    | SelectionSnapshot
    | DialogSnapshot
    | TextInputSnapshot
    | VirtualizationSnapshot;
}

export type DashboardDispatchResult = ControllerResult<DashboardDispatch>;

export interface RecoveryObservation {
  readonly failureCode: string | null;
  readonly recovered: boolean;
  readonly phase: MemoryHostState["phase"];
  readonly recoveryState: MemoryHostState["recoveryState"];
  readonly terminalText: string;
}

export interface LifecycleObservation {
  readonly cancelledBuildId: string | null;
  readonly closeReason: RetainedHostState["closeReason"];
  readonly phase: RetainedHostState["phase"];
  readonly queueSize: number;
  readonly recoveryState: RetainedHostState["recoveryState"];
}

export interface DashboardApp {
  readonly nav: MenuController;
  readonly sidebar: MenuController;
  readonly tabs: TabsController;
  readonly dialog: DialogController;
  readonly search: TextInputController;
  readonly data: VirtualizationController;
  readonly snapshot: () => DashboardSnapshot;
  readonly dispatch: (target: DashboardTarget, input: ControllerInput) => DashboardDispatchResult;
  readonly openDialog: () => ControllerResult<DialogSnapshot>;
  readonly render: (
    viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  ) => ReturnType<typeof renderResponsiveSurface>;
}

export function createDashboardApp(): DashboardApp {
  const nav = new MenuController({ items: NAV_ITEMS });
  const sidebar = new MenuController({ items: SIDEBAR_ITEMS });
  const tabs = new TabsController({ items: TAB_ITEMS });
  const dialog = new DialogController({ focusableIds: ["dialog.confirm", "dialog.cancel"] });
  const search = new TextInputController({ value: "", maxLength: 80 });
  const data = new VirtualizationController({
    itemCount: DATA_ROWS.length,
    viewportSize: 3,
    overscan: 1,
  });
  let target: DashboardTarget = "tabs";

  const snapshot = (): DashboardSnapshot =>
    Object.freeze({
      target,
      nav: nav.snapshot,
      sidebar: sidebar.snapshot,
      tabs: tabs.snapshot,
      dialog: dialog.snapshot,
      search: search.snapshot,
      data: data.snapshot,
    });

  const dispatch = (
    nextTarget: DashboardTarget,
    input: ControllerInput,
  ): DashboardDispatchResult => {
    target = nextTarget;
    switch (nextTarget) {
      case "nav":
        return selectionDispatch(nextTarget, nav, input);
      case "sidebar":
        return selectionDispatch(nextTarget, sidebar, input);
      case "tabs":
        return selectionDispatch(nextTarget, tabs, input);
      case "dialog":
        return dialogDispatch(nextTarget, dialog, input);
      case "search":
        return inputDispatch(nextTarget, search, input);
      case "data":
        return virtualizationDispatch(nextTarget, data, input);
    }
  };

  return Object.freeze({
    nav,
    sidebar,
    tabs,
    dialog,
    search,
    data,
    snapshot,
    dispatch,
    openDialog: () => dialog.open("nav.runs"),
    render: (viewport: Readonly<{ readonly columns: number; readonly rows: number }>) =>
      renderDashboard(viewport, snapshot()),
  });
}

function selectionDispatch(
  target: DashboardTarget,
  controller: MenuController | TabsController,
  input: ControllerInput,
): DashboardDispatchResult {
  const result = controller.dispatch(input);
  if (!result.ok) return failure(result.error);
  return success({ target, ...result.value });
}

function dialogDispatch(
  target: DashboardTarget,
  controller: DialogController,
  input: ControllerInput,
): DashboardDispatchResult {
  const result = controller.dispatch(input);
  if (!result.ok) return failure(result.error);
  return success({ target, ...result.value });
}

function inputDispatch(
  target: DashboardTarget,
  controller: TextInputController,
  input: ControllerInput,
): DashboardDispatchResult {
  const result = controller.dispatch(input);
  if (!result.ok) return failure(result.error);
  return success({ target, ...result.value });
}

function virtualizationDispatch(
  target: DashboardTarget,
  controller: VirtualizationController,
  input: ControllerInput,
): DashboardDispatchResult {
  const result = controller.dispatch(input);
  if (!result.ok) return failure(result.error);
  return success({ target, ...result.value });
}

function renderDashboard(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  state: DashboardSnapshot,
): ReturnType<typeof renderResponsiveSurface> {
  const primitives: readonly ResponsivePrimitiveInput[] = [
    {
      id: 1n,
      kind: "navbar",
      label: "sytui shell",
      items: NAV_ITEMS.map((item) => ({ id: itemId(item.id), label: item.label })),
      selectedIndex: state.nav.activeIndex,
    },
    {
      id: 2n,
      kind: "sidebar",
      label: "projects",
      items: SIDEBAR_ITEMS.map((item) => ({ id: itemId(item.id), label: item.label })),
      selectedIndex: state.sidebar.activeIndex,
    },
    {
      id: 3n,
      kind: "panel",
      label: "run summary",
      content: [
        `tab: ${TAB_ITEMS[state.tabs.activeIndex]?.label ?? "none"}`,
        `filter: ${state.search.value || "all"}`,
        `focus: ${state.target}`,
      ],
    },
    {
      id: 4n,
      kind: "dialog",
      label: "run details",
      content: [state.dialog.open ? "choose an action" : "dialog closed"],
      disabled: !state.dialog.open,
    },
    {
      id: 5n,
      kind: "tabs",
      label: "views",
      items: TAB_ITEMS.map((item) => ({ id: itemId(item.id), label: item.label })),
      selectedIndex: state.tabs.activeIndex,
    },
    {
      id: 6n,
      kind: "table",
      label: "jobs",
      columns: [
        { id: "name", label: "name" },
        { id: "state", label: "state" },
        { id: "age", label: "age" },
      ],
      rows: DATA_ROWS.slice(state.data.start, state.data.end),
    },
    {
      id: 7n,
      kind: "chart",
      label: "throughput",
      points: [0.2, 0.48, 0.62, 0.81, 0.74],
    },
    {
      id: 8n,
      kind: "list",
      label: "recent files",
      items: ["README.md", "PLAN.md", "DECISIONS.md"].map((label, index) => ({
        id: BigInt(index + 1),
        label,
      })),
    },
    {
      id: 9n,
      kind: "editor",
      label: "search",
      content: [state.search.value || "type to filter jobs"],
    },
  ];
  return renderResponsiveSurface({
    sessionGeneration: 1n,
    revision: stateRevision(state),
    viewport,
    primitives,
    focusedId: focusedPrimitiveId(state.target),
    profile: { ascii: true, noColor: true, motion: "none" },
  });
}

function stateRevision(state: DashboardSnapshot): bigint {
  return [
    state.nav.revision,
    state.sidebar.revision,
    state.tabs.revision,
    state.dialog.revision,
    state.search.revision,
    state.data.revision,
  ].reduce((highest, revision) => (revision > highest ? revision : highest), 0n);
}

function focusedPrimitiveId(target: DashboardTarget): bigint {
  switch (target) {
    case "nav":
      return 1n;
    case "sidebar":
      return 2n;
    case "dialog":
      return 4n;
    case "tabs":
      return 5n;
    case "data":
      return 6n;
    case "search":
      return 9n;
  }
}

function itemId(value: string): bigint {
  return BigInt(
    Array.from(value).reduce((sum, character) => sum + (character.codePointAt(0) ?? 0), 0),
  );
}

export function exerciseRecovery(): MemoryHostResult<RecoveryObservation> {
  const host = createMemoryHost(1n, {
    faults: [
      Object.freeze({ kind: "short-write", offset: 0, acceptedBytes: 1 }),
      Object.freeze({ kind: "failure", offset: 1 }),
    ],
  });
  const opened = host.open();
  if (!opened.ok) return failureFromHost<RecoveryObservation>(opened);
  const admitted = host.replaceScene(sceneFixture);
  if (!admitted.ok) return failureFromHost<RecoveryObservation>(admitted);
  const rendered = host.render();
  const failureCode = rendered.ok ? null : rendered.error.code;
  if (rendered.ok) {
    return hostSuccess({
      failureCode,
      recovered: false,
      phase: host.state.phase,
      recoveryState: host.state.recoveryState,
      terminalText: host.state.terminal.text,
    });
  }
  const recovery = host.recover();
  if (!recovery.ok) return failureFromHost<RecoveryObservation>(recovery);
  return hostSuccess({
    failureCode,
    recovered: recovery.value.status === "completed",
    phase: host.state.phase,
    recoveryState: host.state.recoveryState,
    terminalText: host.state.terminal.text,
  });
}

export function exerciseLifecycle(): RetainedHostResult<LifecycleObservation> {
  const host = createRetainedHost(1n, { queueCapacity: 4 });
  const opened = host.open();
  if (!opened.ok) return opened;
  const admitted = host.admitScene(sceneFixture);
  if (!admitted.ok) return admitted;
  const reduced = host.reduceNext();
  if (!reduced.ok) return reduced;
  const build = host.beginFrameBuild();
  if (!build.ok) return build;
  const cancelled = host.cancelFrameBuild("consumer cancellation");
  if (!cancelled.ok) return cancelled;
  const closed = host.close("cancelled");
  if (!closed.ok) return closed;
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      cancelledBuildId: cancelled.value.cancellation?.buildId ?? null,
      closeReason: closed.value.state.closeReason,
      phase: closed.value.state.phase,
      queueSize: closed.value.state.scheduler.queue.length,
      recoveryState: closed.value.state.recoveryState,
    }),
  });
}

export function replayFixture(): ScenarioRunnerResult<ReplayResult> {
  const target: ReplayTarget = {
    dispatch: () => ({ ok: true as const, value: { status: "accepted" as const } }),
  };
  return replayScenario(scenarioFixture, { target });
}

export function diagnoseFixture(): ScenarioRunnerResult<DoctorReport> {
  return runDoctor(scenarioFixture);
}

function success<Value>(value: Value): ControllerResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: ControllerError): ControllerResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function failureFromHost<Value>(result: MemoryHostResult<unknown>): MemoryHostResult<Value> {
  if (result.ok) throw new Error("host failure mapper received success");
  return Object.freeze({ ok: false as const, error: result.error });
}

function hostSuccess<Value>(value: Value): MemoryHostResult<Value> {
  return Object.freeze({ ok: true as const, value });
}
