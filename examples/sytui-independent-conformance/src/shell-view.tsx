/** @jsxImportSource @sytui/jsx */

import { type UIActionBinding, type UIElement } from "@sytui/jsx";
import {
  Button,
  Dialog,
  Focusable,
  Input,
  List,
  Navbar,
  Panel,
  Popover,
  Sidebar,
  Stack,
  Table,
  Tabs,
  Text,
} from "@sytui/ui";

import type {
  ShellDataState,
  ShellSnapshot,
  ShellTarget,
  ShellWidgetControllers,
} from "./shell.js";

const DEFAULT_LAYOUT = Object.freeze({
  direction: "column" as const,
  width: Object.freeze({ kind: "fraction" as const, weight: 1 }),
  height: Object.freeze({ kind: "fraction" as const, weight: 1 }),
  overflow: "clip" as const,
});

const JOBS = Object.freeze([
  Object.freeze({ label: "jobs: build ready", detail: "build · ready · 12s" }),
  Object.freeze({ label: "tests running", detail: "tests · running · 8s" }),
  Object.freeze({ label: "release queued", detail: "release · queued · --" }),
]);

export function authoredShell(
  state: ShellSnapshot,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  widgets?: ShellWidgetControllers,
): UIElement {
  const viewState = responsiveShellState(state, viewport.columns);
  const narrow = viewport.columns < 40;
  const compact = narrow && viewport.columns <= 20 && viewport.rows <= 12;
  const sidebarWidth = narrow
    ? viewport.columns
    : Math.min(viewport.columns, Math.max(12, Math.floor(viewport.columns * 0.24)));
  const activeTarget = activeShellTarget(viewState);
  return (
    <Stack id="shell-root" style={{ layout: DEFAULT_LAYOUT }} direction="column">
      {navigationView(viewState, narrow, activeTarget, widgets, compact)}
      {contentView(viewState, viewport, narrow, sidebarWidth, activeTarget, widgets)}
      {statusFooter(viewState, viewport.columns)}
      <Text
        id="focus-help"
        text={focusHelp(activeTarget, viewport.columns)}
        tone="muted"
        semantics={{
          role: "status",
          name: "focus help",
          description: "controls for the focused surface",
          value: focusHelp(activeTarget, viewport.columns),
          live: "off",
        }}
        style={{
          layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: cells(1), overflow: "clip" },
          paint: { emphasis: ["dim"] },
        }}
      />
      <Text
        id="key-legend"
        text={keyLegend(viewState, viewport.columns)}
        tone="muted"
        semantics={{
          role: "status",
          name: "keyboard legend",
          description: "keyboard and pointer controls",
          value: keyLegend(viewState, viewport.columns),
          live: "off",
        }}
        style={{
          layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: cells(1), overflow: "clip" },
          paint: { emphasis: ["dim"] },
        }}
      />
    </Stack>
  );
}

function navigationView(
  state: ShellSnapshot,
  narrow: boolean,
  activeTarget: ShellTarget,
  widgets: ShellWidgetControllers | undefined,
  compact: boolean,
): UIElement {
  return (
    <Navbar
      id="navigation"
      label="navigation"
      semantics={{
        role: "application",
        name: "navigation",
        description: "workspace navigation",
        value: navigationStatus(state, narrow),
      }}
      style={{
        layout: { ...DEFAULT_LAYOUT, direction: "row", gap: compact ? 0 : 1, height: cells(2) },
        paint: { background: "black" },
      }}
      bindings={navigationBindings()}
    >
      <Text
        text={narrow ? "sytui" : "sytui workspace"}
        tone="accent"
        style={{ paint: { emphasis: ["bold"] } }}
      />
      {compact ? null : (
        <Text
          text={navigationStatus(state, narrow)}
          tone={activeTarget === "navbar" ? "accent" : "muted"}
        />
      )}
      <Button
        id="open-run"
        label="open run"
        commandId="shell.dialog.open"
        style={{
          ...(compact
            ? {
                layout: {
                  ...DEFAULT_LAYOUT,
                  width: { kind: "auto" },
                  height: cells(1),
                  padding: 0,
                  overflow: "clip",
                },
              }
            : {}),
          paint:
            activeTarget === "navbar"
              ? { foreground: "cyan", emphasis: ["bold", "underline"] }
              : { foreground: "default" },
        }}
        bindings={bindings("shell.dialog.open", ["enter"], true)}
      >
        <Text text={activeTarget === "navbar" ? "[run]" : "run"} tone="accent" />
      </Button>
      {compact ? null : runHint(state, widgets)}
    </Navbar>
  );
}

function runHint(state: ShellSnapshot, widgets: ShellWidgetControllers | undefined): UIElement {
  const open = state.target === "navbar" && state.navbarIndex === 1 && !state.dialogOpen;
  return (
    <Popover
      id="run-hint"
      label="run hint"
      role="menu"
      description="keyboard and pointer shortcuts for the run dialog"
      anchorId="open-run"
      open={open}
      controller={open ? widgets?.popover : undefined}
      style={{
        layout: { ...DEFAULT_LAYOUT, width: cells(30), height: cells(1), padding: 0 },
        paint: { background: "black", foreground: "yellow" },
      }}
    >
      <Text text="enter or click run for details" tone="muted" />
    </Popover>
  );
}

function contentView(
  state: ShellSnapshot,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  narrow: boolean,
  sidebarWidth: number,
  activeTarget: ShellTarget,
  widgets: ShellWidgetControllers | undefined,
): UIElement {
  const contentDirection = narrow ? "column" : "row";
  return (
    <Stack
      id="content"
      direction={contentDirection}
      style={{
        layout: { ...DEFAULT_LAYOUT, direction: contentDirection, gap: 1, height: fraction(1) },
      }}
    >
      {sidebarView(state, narrow, sidebarWidth, widgets)}
      {workspaceView(state, viewport, narrow, activeTarget, widgets)}
    </Stack>
  );
}

function sidebarView(
  state: ShellSnapshot,
  narrow: boolean,
  sidebarWidth: number,
  widgets: ShellWidgetControllers | undefined,
): UIElement {
  return (
    <Sidebar
      id="explorer"
      label="explorer"
      width={sidebarWidth}
      semantics={{
        role: "list",
        name: "explorer",
        description: "workspace sections",
        value: sidebarLabel(state.sidebarIndex),
      }}
      style={{ paint: { background: "black" } }}
      bindings={sidebarBindings()}
    >
      <Text text={narrow ? "files" : "explorer"} tone="muted" />
      <List
        id="sidebar-list"
        label="sections"
        navigation={false}
        maxVisibleItems={narrow && sidebarWidth <= 20 ? 1 : undefined}
        controller={widgets?.sidebar}
        selectedId={sidebarItemId(state.sidebarIndex)}
        items={[
          { id: "sidebar-workspace", label: "workspace", commandId: "shell.sidebar.select.0" },
          { id: "sidebar-components", label: "components", commandId: "shell.sidebar.select.1" },
          { id: "sidebar-docs", label: "docs", commandId: "shell.sidebar.select.2" },
        ]}
        style={{ layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: fraction(1) } }}
      />
    </Sidebar>
  );
}

function workspaceView(
  state: ShellSnapshot,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  narrow: boolean,
  activeTarget: ShellTarget,
  widgets: ShellWidgetControllers | undefined,
): UIElement {
  return (
    <Panel
      id="workspace"
      label="workspace"
      semantics={{
        role: "region",
        name: "workspace",
        description: "active workspace content",
        value: tabLabel(state.tabIndex),
        state: { expanded: activeTarget !== "navbar" && activeTarget !== "sidebar" },
      }}
      style={{
        layout: {
          ...DEFAULT_LAYOUT,
          height: fraction(1),
          width: fraction(1),
          padding: narrow ? 0 : 1,
        },
        paint: { background: "black" },
      }}
    >
      <Text text={narrow ? "overview" : workspaceHeading(state)} tone="accent" />
      {narrow ? dataStateBanner(state) : null}
      {narrow ? null : <Text text={workspaceSummary(state)} tone="muted" />}
      {tabsView(state, viewport.columns >= 80, activeTarget === "tabs", widgets)}
      <Input
        id="filter"
        label="filter jobs"
        value={state.searchValue}
        controller={widgets?.search}
        placeholder={narrow ? "filter" : "filter jobs"}
        semantics={{
          role: "textbox",
          name: "filter jobs",
          description: "filter the jobs list",
          value: state.searchValue,
        }}
        style={focusPaint(activeTarget === "search")}
        bindings={[
          ...bindings("shell.search.focus", ["/"], true),
          ...bindings("shell.search.clear", ["escape"], false),
        ]}
      />
      {jobsView(state, viewport.columns < 80, activeTarget === "jobs", widgets)}
      <Text
        text={viewport.columns < 24 ? "recent files" : recentFiles(state)}
        tone={activeTarget === "jobs" ? "accent" : "default"}
      />
      {viewport.columns < 24 ? null : <Text text={throughput(state)} tone="muted" />}
      {runDialog(state, narrow, widgets)}
    </Panel>
  );
}

function tabsView(
  state: ShellSnapshot,
  showOutput: boolean,
  focused: boolean,
  widgets: ShellWidgetControllers | undefined,
): UIElement {
  const labels = showOutput
    ? (["summary", "activity", "output"] as const)
    : (["summary", "activity"] as const);
  const activeIndex = Math.min(state.tabIndex, labels.length - 1);
  const activeLabel = labels[activeIndex] ?? "summary";
  return (
    <Focusable
      id="views"
      label="views"
      role="tablist"
      semantics={{
        role: "tablist",
        name: "views",
        description: "workspace views",
        value: activeLabel,
        state: { selected: true },
      }}
      style={{
        ...focusPaint(focused),
        layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: cells(1) },
        interaction: { focusable: true, disabled: false, pointerEvents: "auto" },
      }}
      bindings={tabBindings()}
    >
      <Tabs
        id="views-tabs"
        label="view options"
        controller={showOutput ? widgets?.tabs : undefined}
        activeId={activeLabel}
        items={labels.map((label, index) => ({
          id: label,
          label,
          commandId: `shell.tabs.select.${index}`,
          panel: Text({ text: `${label} view`, tone: "muted" }),
        }))}
      />
    </Focusable>
  );
}

function jobsView(
  state: ShellSnapshot,
  compact: boolean,
  focused: boolean,
  widgets: ShellWidgetControllers | undefined,
): UIElement {
  const columns = compact
    ? [{ id: "job", label: "jobs" }]
    : [
        { id: "job", label: "job" },
        { id: "detail", label: "detail" },
      ];
  const matching = JOBS.filter((job) => matchesQuery(job, state.searchValue));
  const dataState = effectiveDataState(state.dataState, matching.length, state.searchValue);
  const visibleJobs = dataState.kind === "ready" ? matching : [];
  const rows = visibleJobs.map((job, index) => ({
    id: `job-${index}`,
    cells: compact ? [job.label] : [job.label, job.detail],
    commandId: `shell.jobs.select.${index}`,
  }));
  return (
    <Focusable
      id="jobs"
      label="jobs"
      role="grid"
      semantics={{
        role: "grid",
        name: "jobs",
        description: "recent workspace jobs",
        value: `state ${dataState.kind} · offset ${state.jobOffset}`,
      }}
      style={{
        ...focusPaint(focused),
        layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: cells(4) },
        interaction: { focusable: true, disabled: false, pointerEvents: "auto" },
      }}
      bindings={jobBindings()}
    >
      <Table
        id="jobs-table"
        label="jobs table"
        columns={columns}
        rows={rows}
        navigation={false}
        selectedId={`job-${state.jobOffset}`}
        controller={widgets?.jobs}
        rowCommandId="shell.jobs.activate"
        emptyLabel={dataStateMessage(dataState, state.searchValue)}
      >
        {dataStateNotice(dataState, focused)}
      </Table>
    </Focusable>
  );
}

function effectiveDataState(
  dataState: ShellDataState,
  matchingJobs: number,
  query: string,
): ShellDataState {
  if (dataState.kind !== "ready") return dataState;
  if (matchingJobs > 0) return dataState;
  return {
    kind: "empty",
    message: `no jobs match ${JSON.stringify(query)}`,
  };
}

function dataStateBanner(state: ShellSnapshot): UIElement | null {
  const dataState = effectiveDataState(
    state.dataState,
    jobMatchCount(state.searchValue),
    state.searchValue,
  );
  if (dataState.kind === "ready") return null;
  const message = dataStateMessage(dataState, state.searchValue);
  return (
    <Text
      id="workspace-state"
      text={message}
      tone={dataState.kind === "failure" ? "danger" : "muted"}
      semantics={{
        role: dataState.kind === "loading" ? "progressbar" : "status",
        name: `${dataState.kind} jobs`,
        description: "compact jobs state",
        value: message,
        live: dataState.kind === "failure" ? "assertive" : "polite",
      }}
      style={{ layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: cells(1) } }}
    />
  );
}

function dataStateMessage(dataState: ShellDataState, query: string): string {
  if (dataState.kind === "ready") return `no jobs match ${JSON.stringify(query)}`;
  if (dataState.kind === "empty") return dataState.message ?? "no jobs available";
  if (dataState.kind === "loading") return dataState.message ?? "loading jobs";
  return dataState.message;
}

function dataStateNotice(dataState: ShellDataState, focused: boolean): UIElement | null {
  if (dataState.kind === "ready") return null;
  const message = dataStateMessage(dataState, "");
  const detail = dataState.kind === "failure" ? (dataState.retryLabel ?? "retry") : undefined;
  const text = detail === undefined ? message : `${message} · ${detail}`;
  return (
    <Text
      id="jobs-state"
      text={text}
      tone={dataState.kind === "failure" ? "danger" : "muted"}
      semantics={{
        role: dataState.kind === "loading" ? "progressbar" : "status",
        name: `${dataState.kind} jobs`,
        description: focused ? "focused jobs state" : "jobs state",
        value: message,
        live: dataState.kind === "failure" ? "assertive" : "polite",
      }}
      style={{
        layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: cells(1), overflow: "clip" },
      }}
    />
  );
}

function runDialog(
  state: ShellSnapshot,
  narrow: boolean,
  widgets: ShellWidgetControllers | undefined,
): UIElement {
  return (
    <Dialog
      id="run-details"
      layer="modal"
      open={state.dialogOpen}
      controller={widgets?.dialog}
      style={{
        layout: {
          ...DEFAULT_LAYOUT,
          width: fraction(1),
          height: state.dialogOpen ? cells(narrow ? 7 : 6) : cells(0),
          padding: state.dialogOpen ? 1 : 0,
          overflow: "clip",
        },
        paint: {
          foreground: state.dialogOpen ? "white" : "default",
          background: state.dialogOpen ? "blue" : "default",
          emphasis: state.dialogOpen ? ["bold"] : [],
        },
        interaction: {
          disabled: !state.dialogOpen,
          focusable: true,
          pointerEvents: "auto",
        },
      }}
      semantics={{
        role: "dialog",
        name: "run details",
        description: "enter a note for the selected run",
        value: state.modalValue,
        state: { disabled: !state.dialogOpen, expanded: state.dialogOpen },
        live: "polite",
      }}
      bindings={[
        ...bindings("shell.dialog.close", ["escape"], true, !state.dialogOpen),
        ...bindings("shell.dialog.submit", ["enter"], false, !state.dialogOpen),
      ]}
    >
      <Text
        text={
          state.dialogOpen
            ? `run details\nnote: [${state.modalValue || "type a note"}]\nesc close`
            : ""
        }
      />
      {state.dialogOpen ? (
        <Stack
          id="run-actions"
          direction={narrow ? "column" : "row"}
          style={{
            layout: {
              ...DEFAULT_LAYOUT,
              direction: narrow ? "column" : "row",
              gap: narrow ? 0 : 2,
              height: cells(narrow ? 2 : 1),
            },
          }}
        >
          <Text
            id="queue-run"
            text="[enter] queue run"
            tone="success"
            semantics={{ role: "button", name: "queue run", value: "submit run" }}
            bindings={pointerBinding("shell.dialog.submit.button", "queue run")}
          />
          <Text
            id="cancel-run"
            text="[esc] cancel"
            tone="muted"
            semantics={{ role: "button", name: "cancel run", value: "close dialog" }}
            bindings={pointerBinding("shell.dialog.close.button", "cancel run")}
          />
        </Stack>
      ) : null}
    </Dialog>
  );
}

function statusFooter(state: ShellSnapshot, columns: number): readonly (UIElement | null)[] {
  return [
    <Text
      id="status"
      text={statusText(state, columns)}
      tone={statusTone(state.statusMessage)}
      style={{ layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: cells(1) } }}
    />,
  ];
}

function statusText(state: ShellSnapshot, columns: number): string {
  if (columns < 24) return compactStatus(state.statusMessage);
  return `status: ${state.statusMessage}`;
}

function compactStatus(status: string): string {
  if (status === "ready") return "ok";
  if (status.startsWith("shell:")) return `! ${status.slice("shell:".length).trim()}`;
  if (status.startsWith("run queued")) return "queued";
  return status;
}

function statusTone(status: string): "default" | "muted" | "accent" | "danger" | "success" {
  if (status.startsWith("shell:")) return "danger";
  if (status === "ready") return "muted";
  if (status.startsWith("run queued")) return "success";
  return "accent";
}
function activeShellTarget(state: ShellSnapshot): ShellTarget {
  return state.dialogOpen ? "dialog" : state.target;
}

function responsiveShellState(state: ShellSnapshot, columns: number): ShellSnapshot {
  if (columns >= 80 || state.tabIndex < 2) return state;
  return Object.freeze({ ...state, tabIndex: 1 });
}

function workspaceHeading(state: ShellSnapshot): string {
  const pages = ["overview", "activity", "settings"] as const;
  const page = pages[state.navbarIndex] ?? pages[0];
  return page === "overview" ? "workspace overview" : `${page} workspace`;
}

function workspaceSummary(state: ShellSnapshot): string {
  const section = sidebarLabel(state.sidebarIndex);
  const view = tabLabel(state.tabIndex);
  return `${section} / ${view} · ${jobMatchCount(state.searchValue)} jobs`;
}

function recentFiles(state: ShellSnapshot): string {
  if (state.sidebarIndex === 2) return "recent files: TECH.md PLAN.md README.md";
  if (state.sidebarIndex === 1) return "recent files: Button.tsx Panel.tsx Input.tsx";
  return "recent files: README.md PLAN.md DECISIONS.md";
}

function throughput(state: ShellSnapshot): string {
  return state.tabIndex === 1 ? "activity: ..-^^" : "throughput: ..-^^";
}

function navigationStatus(state: ShellSnapshot, narrow: boolean): string {
  const labels = ["overview", "activity", "settings"] as const;
  const label = labels[state.navbarIndex] ?? labels[0];
  return narrow ? `#${state.navbarIndex + 1}` : `${state.navbarIndex + 1}/3 ${label}`;
}

function sidebarLabel(index: number): string {
  const labels = ["workspace", "components", "docs"] as const;
  return labels[index] ?? labels[0];
}

function sidebarItemId(index: number): string {
  return `sidebar-${sidebarLabel(index)}`;
}

function tabLabel(index: number): string {
  const labels = ["summary", "activity", "output"] as const;
  return labels[index] ?? labels[0];
}

function matchesQuery(job: (typeof JOBS)[number], query: string): boolean {
  const normalized = query.trim().toLowerCase();
  return normalized.length === 0 || `${job.label} ${job.detail}`.toLowerCase().includes(normalized);
}

function jobMatchCount(query: string): number {
  return JOBS.filter((job) => matchesQuery(job, query)).length;
}

function focusPaint(active: boolean): Readonly<{
  readonly paint: Readonly<{
    readonly foreground: string;
    readonly emphasis: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
  }>;
}> {
  return active
    ? { paint: { foreground: "cyan", emphasis: ["bold", "inverse"] } }
    : { paint: { foreground: "default", emphasis: [] } };
}

function keyLegend(state: ShellSnapshot, columns: number): string {
  if (columns < 24) return state.dialogOpen ? "esc close type" : "tab 1-3 / filter";
  if (columns < 60)
    return state.dialogOpen ? "esc close type note" : "tab focus 1-3 select enter run";
  return state.dialogOpen
    ? "esc close   type note   click outside blocked"
    : "tab focus   1-3 select   enter run   click select   / filter";
}

function focusHelp(target: ShellTarget, columns: number): string {
  const compact = columns < 40;
  switch (target) {
    case "navbar":
      return compact
        ? "nav focused · enter run"
        : "navigation focused · left/right move · enter run";
    case "sidebar":
      return compact
        ? "files focused · space select"
        : "explorer focused · up/down move · space select";
    case "tabs":
      return compact
        ? "views focused · tab move"
        : "views focused · tab/backtab move · enter select";
    case "search":
      return compact ? "filter focused · type" : "filter focused · type to narrow jobs · esc clear";
    case "jobs":
      return compact
        ? "jobs focused · 1-3 select"
        : "jobs focused · pageup/pagedown move · . select";
    case "dialog":
      return compact ? "dialog focused · esc close" : "run details focused · type note · esc close";
  }
}

function navigationBindings(): readonly UIActionBinding[] {
  return [
    ...bindings("shell.nav.next", ["right"], false),
    ...bindings("shell.nav.previous", ["left"], false),
    ...bindings("shell.dialog.open", ["enter"], true),
    ...[0, 1, 2].map((index) => keyboardSelectionBinding("navbar", index, String(index + 1))),
  ];
}

function sidebarBindings(): readonly UIActionBinding[] {
  return [
    ...bindings("shell.sidebar.next", ["down"], false),
    ...bindings("shell.sidebar.previous", ["up"], false),
    ...bindings("shell.sidebar.activate", ["space"], true),
    keyboardSelectionBinding("sidebar", 0, "1"),
    keyboardSelectionBinding("sidebar", 1, "2"),
    keyboardSelectionBinding("sidebar", 2, "3"),
  ];
}

function tabBindings(): readonly UIActionBinding[] {
  return [
    ...bindings("shell.tabs.next", ["tab"], false),
    ...bindings("shell.tabs.previous", ["backtab"], false),
    ...bindings("shell.tabs.activate", ["enter", "space"], true),
    keyboardSelectionBinding("tabs", 0, "1"),
    keyboardSelectionBinding("tabs", 1, "2"),
    keyboardSelectionBinding("tabs", 2, "3"),
  ];
}

function jobBindings(): readonly UIActionBinding[] {
  return [
    ...bindings("shell.jobs.next", ["pagedown"], false),
    ...bindings("shell.jobs.previous", ["pageup"], false),
    ...bindings("shell.jobs.activate", ["."], true),
    keyboardSelectionBinding("jobs", 0, "1"),
    keyboardSelectionBinding("jobs", 1, "2"),
    keyboardSelectionBinding("jobs", 2, "3"),
  ];
}

function keyboardSelectionBinding(
  target: "navbar" | "sidebar" | "tabs" | "jobs",
  index: number,
  key: string,
): UIActionBinding {
  return {
    commandId: `shell.${actionTargetName(target)}.select.${index}`,
    title: `select ${target} ${index + 1}`,
    keyboardRoutes: [{ keys: [key] }],
    pointerRoutes: [{ gesture: "context", button: "secondary" }],
  };
}

function actionTargetName(target: "navbar" | "sidebar" | "tabs" | "jobs"): string {
  return target === "navbar" ? "nav" : target;
}

function bindings(
  commandId: string,
  keys: readonly string[],
  pointer: boolean,
  disabled = false,
): readonly UIActionBinding[] {
  return [
    {
      commandId,
      title: commandId,
      disabled,
      keyboardRoutes: [{ keys }],
      pointerRoutes: pointer
        ? [{ gesture: "activate", button: "primary" as const }]
        : [{ gesture: "context" as const, button: "secondary" as const }],
    },
  ];
}

function pointerBinding(commandId: string, title: string): readonly UIActionBinding[] {
  return [
    {
      commandId,
      title,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    },
  ];
}

function cells(value: number): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return { kind: "cells", value: Math.max(0, Math.floor(value)) };
}

function fraction(
  weight: number,
): Readonly<{ readonly kind: "fraction"; readonly weight: number }> {
  return { kind: "fraction", weight };
}
