/** @jsxImportSource @sytui/jsx */

import { Overlay, type UIActionBinding, type UIElement } from "@sytui/jsx";
import { Button, Focusable, Input, Navbar, Panel, Sidebar, Stack, Text } from "@sytui/ui";

import type { ShellSnapshot } from "./shell.js";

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
    : Math.max(10, Math.floor(viewport.columns * 0.24));
  const contentDirection = narrow ? "column" : "row";
  return (
    <Stack id="shell-root" style={{ layout: DEFAULT_LAYOUT }} direction="column">
      <Navbar
        id="navigation"
        label="navigation"
        style={{ layout: { ...DEFAULT_LAYOUT, direction: "row", height: cells(2) } }}
        bindings={navigationBindings()}
      >
        <Text text={narrow ? "sytui" : "sytui workspace"} tone="accent" />
        <Button
          id="open-run"
          label="open run"
          commandId="shell.dialog.open"
          bindings={bindings("shell.dialog.open", ["enter"], true)}
        >
          <Text text="run" />
        </Button>
      </Navbar>
      <Stack
        id="content"
        direction={contentDirection}
        style={{ layout: { ...DEFAULT_LAYOUT, direction: contentDirection, height: fraction(1) } }}
      >
        <Sidebar id="explorer" label="explorer" width={sidebarWidth} bindings={sidebarBindings()}>
          <Text text={narrow ? "files" : "explorer"} tone="muted" />
          <Text
            text={`> ${state.sidebarIndex === 0 ? "workspace" : state.sidebarIndex === 1 ? "components" : "docs"}`}
          />
          <Text text="  components" />
          <Text text="  docs" />
        </Sidebar>
        <Panel
          id="workspace"
          label="workspace"
          style={{ layout: { ...DEFAULT_LAYOUT, height: fraction(1), width: fraction(1) } }}
        >
          <Text text={narrow ? "overview" : "workspace overview"} tone="accent" />
          <Focusable id="views" label="views" role="tablist" bindings={tabBindings()}>
            <Text
              text={`tabs: ${state.tabIndex === 0 ? "summary" : state.tabIndex === 1 ? "activity" : "output"}`}
            />
          </Focusable>
          <Input
            id="filter"
            label="filter jobs"
            value={state.searchValue}
            placeholder={narrow ? "filter" : "filter jobs"}
            bindings={bindings("shell.search.focus", ["/"], true)}
          />
          <Focusable id="jobs" label="jobs" role="grid" bindings={jobBindings()}>
            <Text
              text={`jobs: build ready | tests running | release queued | offset ${state.jobOffset}`}
            />
          </Focusable>
          <Text text={narrow ? "recent files" : "recent files: README.md PLAN.md DECISIONS.md"} />
          <Text text="throughput: ..-^^" />
          <Overlay
            id="run-details"
            layer="modal"
            style={{
              layout: { ...DEFAULT_LAYOUT, width: fraction(1), height: fraction(1) },
              interaction: {
                disabled: !state.dialogOpen,
                focusable: true,
                pointerEvents: "auto",
              },
            }}
            semantics={{
              role: "dialog",
              name: "run details",
              state: { disabled: !state.dialogOpen },
            }}
            bindings={bindings("shell.dialog.close", ["escape"], true, !state.dialogOpen)}
          >
            <Text
              text={
                state.dialogOpen
                  ? `run details: ${state.modalValue || "type a note"} (confirm / escape)`
                  : ""
              }
            />
          </Overlay>
        </Panel>
      </Stack>
    </Stack>
  );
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
  ];
}

function tabBindings(): readonly UIActionBinding[] {
  return [
    ...bindings("shell.tabs.next", ["tab"], false),
    ...bindings("shell.tabs.previous", ["backtab"], false),
  ];
}

function jobBindings(): readonly UIActionBinding[] {
  return [
    ...bindings("shell.jobs.next", ["pagedown"], false),
    ...bindings("shell.jobs.previous", ["pageup"], false),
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
