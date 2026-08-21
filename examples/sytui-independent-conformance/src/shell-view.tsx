/** @jsxImportSource @sytui/jsx */

import { Overlay, type UIActionBinding, type UIElement } from "@sytui/jsx";
import { Button, Focusable, Input, Navbar, Panel, Sidebar, Stack, Text } from "@sytui/ui";

import type { ShellSnapshot, ShellTarget } from "./shell.js";

const DEFAULT_LAYOUT = Object.freeze({
  direction: "column" as const,
  width: Object.freeze({ kind: "fraction" as const, weight: 1 }),
  height: Object.freeze({ kind: "fraction" as const, weight: 1 }),
  overflow: "clip" as const,
});

export function authoredShell(
  state: ShellSnapshot,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  const narrow = viewport.columns < 40;
  const sidebarWidth = narrow
    ? viewport.columns
    : Math.min(viewport.columns, Math.max(12, Math.floor(viewport.columns * 0.24)));
  const contentDirection = narrow ? "column" : "row";
  const activeTarget = activeShellTarget(state);
  return (
    <Stack id="shell-root" style={{ layout: DEFAULT_LAYOUT }} direction="column">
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
          layout: { ...DEFAULT_LAYOUT, direction: "row", gap: 1, height: cells(2) },
          paint: { background: "black" },
        }}
        bindings={navigationBindings()}
      >
        <Text
          text={narrow ? "sytui" : "sytui workspace"}
          tone="accent"
          style={{ paint: { emphasis: ["bold"] } }}
        />
        <Text
          text={navigationStatus(state, narrow)}
          tone={activeTarget === "navbar" ? "accent" : "muted"}
        />
        <Button
          id="open-run"
          label="open run"
          commandId="shell.dialog.open"
          style={{
            paint:
              activeTarget === "navbar"
                ? { foreground: "cyan", emphasis: ["bold", "underline"] }
                : { foreground: "default" },
          }}
          bindings={bindings("shell.dialog.open", ["enter"], true)}
        >
          <Text text={activeTarget === "navbar" ? "[run]" : "run"} tone="accent" />
        </Button>
      </Navbar>
      <Stack
        id="content"
        direction={contentDirection}
        style={{
          layout: { ...DEFAULT_LAYOUT, direction: contentDirection, gap: 1, height: fraction(1) },
        }}
      >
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
          <Text
            id="sidebar-workspace"
            text={sidebarItem("workspace", state.sidebarIndex === 0)}
            tone={state.sidebarIndex === 0 ? "accent" : "default"}
            semantics={sidebarItemSemantics("workspace", state.sidebarIndex === 0)}
            bindings={selectionBindings("sidebar", 0)}
          />
          <Text
            id="sidebar-components"
            text={sidebarItem("components", state.sidebarIndex === 1)}
            tone={state.sidebarIndex === 1 ? "accent" : "default"}
            semantics={sidebarItemSemantics("components", state.sidebarIndex === 1)}
            bindings={selectionBindings("sidebar", 1)}
          />
          <Text
            id="sidebar-docs"
            text={sidebarItem("docs", state.sidebarIndex === 2)}
            tone={state.sidebarIndex === 2 ? "accent" : "default"}
            semantics={sidebarItemSemantics("docs", state.sidebarIndex === 2)}
            bindings={selectionBindings("sidebar", 2)}
          />
        </Sidebar>
        <Panel
          id="workspace"
          label="workspace"
          semantics={{
            role: "region",
            name: "workspace",
            description: "active workspace content",
            value: tabLabel(state.tabIndex),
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
          <Text text={narrow ? "overview" : "workspace overview"} tone="accent" />
          <Focusable
            id="views"
            label="views"
            role="tablist"
            semantics={{
              role: "tablist",
              name: "views",
              description: "workspace views",
              value: tabLabel(state.tabIndex),
              state: { selected: true },
            }}
            style={focusPaint(activeTarget === "tabs")}
            bindings={tabBindings()}
          >
            <Stack
              id="tab-strip"
              direction="row"
              style={{
                layout: { ...DEFAULT_LAYOUT, direction: "row", gap: 1, height: cells(1) },
              }}
            >
              {tabItems(state.tabIndex, activeTarget === "tabs").map((item) => (
                <Text
                  id={item.id}
                  key={item.id}
                  text={item.text}
                  tone={item.selected ? "accent" : "default"}
                  semantics={item.semantics}
                  bindings={selectionBindings("tabs", item.index)}
                />
              ))}
            </Stack>
          </Focusable>
          <Input
            id="filter"
            label="filter jobs"
            value={state.searchValue}
            placeholder={narrow ? "filter" : "filter jobs"}
            semantics={{
              role: "textbox",
              name: "filter jobs",
              description: "filter the jobs list",
              value: state.searchValue,
            }}
            style={focusPaint(activeTarget === "search")}
            bindings={bindings("shell.search.focus", ["/"], true)}
          />
          <Focusable
            id="jobs"
            label="jobs"
            role="grid"
            semantics={{
              role: "grid",
              name: "jobs",
              description: "recent workspace jobs",
              value: `offset ${state.jobOffset}`,
            }}
            style={focusPaint(activeTarget === "jobs")}
            bindings={jobBindings()}
          >
            <Stack
              id="job-strip"
              direction="row"
              style={{
                layout: { ...DEFAULT_LAYOUT, direction: "row", gap: 1, height: cells(1) },
              }}
            >
              {jobItems(state.jobOffset, activeTarget === "jobs").map((item) => (
                <Text
                  id={item.id}
                  key={item.id}
                  text={item.text}
                  tone={item.selected ? "accent" : "default"}
                  semantics={item.semantics}
                  bindings={selectionBindings("jobs", item.index)}
                />
              ))}
            </Stack>
          </Focusable>
          <Text
            text={narrow ? "recent files" : "recent files: README.md PLAN.md DECISIONS.md"}
            tone={activeTarget === "jobs" ? "accent" : "default"}
          />
          <Text text="throughput: ..-^^" />
          <Overlay
            id="run-details"
            layer="modal"
            style={{
              layout: {
                ...DEFAULT_LAYOUT,
                width: fraction(1),
                height: state.dialogOpen ? cells(narrow ? 5 : 6) : cells(0),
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
            bindings={bindings("shell.dialog.close", ["escape"], true, !state.dialogOpen)}
          >
            <Text
              text={
                state.dialogOpen
                  ? `run details\n${state.modalValue || "type a note"}\nesc close`
                  : ""
              }
            />
          </Overlay>
        </Panel>
      </Stack>
      <Text
        id="key-legend"
        text={keyLegend(state, viewport.columns)}
        tone="muted"
        style={{
          layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: cells(1), overflow: "clip" },
          paint: { emphasis: ["dim"] },
        }}
      />
    </Stack>
  );
}

function activeShellTarget(state: ShellSnapshot): ShellTarget {
  return state.dialogOpen ? "dialog" : state.target;
}

function navigationStatus(state: ShellSnapshot, narrow: boolean): string {
  const labels = ["overview", "activity", "settings"] as const;
  const label = labels[state.navbarIndex] ?? labels[0];
  return narrow ? `#${state.navbarIndex + 1}` : `${state.navbarIndex + 1}/3 ${label}`;
}

function sidebarItem(label: string, selected: boolean): string {
  return `${selected ? ">" : " "} ${label}`;
}

function sidebarItemSemantics(label: string, selected: boolean) {
  return {
    role: "treeitem" as const,
    name: label,
    value: label,
    state: { selected },
  };
}

function sidebarLabel(index: number): string {
  const labels = ["workspace", "components", "docs"] as const;
  return labels[index] ?? labels[0];
}

function tabLabel(index: number): string {
  const labels = ["summary", "activity", "output"] as const;
  return labels[index] ?? labels[0];
}

function tabItems(index: number, focused: boolean) {
  const labels = ["summary", "activity", "output"] as const;
  return labels.map((label, itemIndex) => ({
    id: `tab-${itemIndex}`,
    index: itemIndex,
    selected: index === itemIndex,
    text: `${index === itemIndex && focused ? "* " : "  "}${label}`,
    semantics: {
      role: "tab" as const,
      name: label,
      value: label,
      state: { selected: index === itemIndex },
    },
  }));
}

function jobItems(index: number, focused: boolean) {
  const labels = ["jobs: build ready", "tests running", "release queued"] as const;
  return labels.map((label, itemIndex) => ({
    id: `job-${itemIndex}`,
    index: itemIndex,
    selected: index === itemIndex,
    text: `${index === itemIndex && focused ? "* " : "  "}${label}`,
    semantics: {
      role: "listitem" as const,
      name: label,
      value: label,
      state: { selected: index === itemIndex },
    },
  }));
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

function navigationBindings(): readonly UIActionBinding[] {
  return [
    ...bindings("shell.nav.next", ["right"], false),
    ...bindings("shell.nav.previous", ["left"], false),
    ...bindings("shell.dialog.open", ["enter"], true),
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

function selectionBindings(
  target: "sidebar" | "tabs" | "jobs",
  index: number,
): readonly UIActionBinding[] {
  return bindings(`shell.${target}.select.${index}`, ["enter", "space"], true);
}

function keyboardSelectionBinding(
  target: "sidebar" | "tabs" | "jobs",
  index: number,
  key: string,
): UIActionBinding {
  return {
    commandId: `shell.${target}.select.${index}`,
    title: `select ${target} ${index + 1}`,
    keyboardRoutes: [{ keys: [key] }],
    pointerRoutes: [{ gesture: "context", button: "secondary" }],
  };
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

function cells(value: number): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return { kind: "cells", value: Math.max(0, Math.floor(value)) };
}

function fraction(
  weight: number,
): Readonly<{ readonly kind: "fraction"; readonly weight: number }> {
  return { kind: "fraction", weight };
}
