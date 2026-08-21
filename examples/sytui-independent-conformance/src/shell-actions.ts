import { type UIActionDispatch, type UIActionRegistry } from "@sytui/jsx";

import type { MutableShellState } from "./shell-state.js";

export function registerActions(actions: UIActionRegistry, state: MutableShellState): void {
  const handlers: Record<string, () => void> = {
    "shell.nav.next": () => {
      selectNavbar(state, (state.navbarIndex + 1) % 3);
    },
    "shell.nav.previous": () => {
      selectNavbar(state, (state.navbarIndex + 2) % 3);
    },
    "shell.dialog.open": () => {
      if (!state.dialogOpen && state.modalInvokerNodeId === null) {
        state.modalInvokerNodeId = state.focusedNodeId;
      }
      state.dialogOpen = true;
      state.modalValue = state.searchValue;
      state.statusMessage = "run details opened";
    },
    "shell.dialog.close": () => {
      state.modalInvokerNodeId = null;
      state.dialogOpen = false;
      state.statusMessage = "dialog closed";
    },
    "shell.dialog.submit": () => {
      state.modalInvokerNodeId = null;
      state.dialogOpen = false;
      state.target = "navbar";
      state.statusMessage =
        state.modalValue.length === 0 ? "run queued without a note" : "run queued";
    },
    "shell.dialog.submit.button": () => {
      state.modalInvokerNodeId = null;
      state.dialogOpen = false;
      state.target = "navbar";
      state.statusMessage =
        state.modalValue.length === 0 ? "run queued without a note" : "run queued";
    },
    "shell.dialog.close.button": () => {
      state.modalInvokerNodeId = null;
      state.dialogOpen = false;
      state.statusMessage = "dialog closed";
    },
    "shell.sidebar.next": () => {
      selectSidebar(state, Math.min(2, state.sidebarIndex + 1));
    },
    "shell.sidebar.previous": () => {
      selectSidebar(state, Math.max(0, state.sidebarIndex - 1));
    },
    "shell.sidebar.activate": () => {
      state.target = "sidebar";
      state.statusMessage = "sidebar selected";
    },
    "shell.tabs.next": () => {
      selectTabs(state, (state.tabIndex + 1) % 3);
    },
    "shell.tabs.previous": () => {
      selectTabs(state, (state.tabIndex + 2) % 3);
    },
    "shell.tabs.activate": () => {
      state.target = "tabs";
      state.statusMessage = "tab selected";
    },
    "shell.search.focus": () => {
      state.target = "search";
      state.statusMessage = "filter active";
    },
    "shell.search.clear": () => {
      state.searchValue = "";
      state.jobOffset = 0;
      state.target = "search";
      state.statusMessage = "filter cleared";
    },
    "shell.jobs.next": () => {
      selectJob(state, Math.min(2, state.jobOffset + 1));
    },
    "shell.jobs.previous": () => {
      selectJob(state, Math.max(0, state.jobOffset - 1));
    },
    "shell.jobs.activate": () => {
      state.target = "jobs";
      state.statusMessage = "job selected";
    },
  };
  for (const index of [0, 1, 2]) {
    handlers[`shell.nav.select.${index}`] = () => selectNavbar(state, index);
    handlers[`shell.sidebar.select.${index}`] = () => selectSidebar(state, index);
    handlers[`shell.tabs.select.${index}`] = () => selectTabs(state, index);
    handlers[`shell.jobs.select.${index}`] = () => selectJob(state, index);
  }
  for (const [commandId, handler] of Object.entries(handlers)) {
    const registered = actions.register(commandId, () => {
      handler();
      state.revision += 1n;
    });
    if (!registered.ok) throw new Error(`${registered.error.code}:${commandId}`);
  }
}

export function selectNavbar(state: MutableShellState, index: number): void {
  state.navbarIndex = clampIndex(index);
  state.target = "navbar";
}

export function selectSidebar(state: MutableShellState, index: number): void {
  state.sidebarIndex = clampIndex(index);
  state.target = "sidebar";
}

export function selectTabs(state: MutableShellState, index: number): void {
  state.tabIndex = clampIndex(index);
  state.target = "tabs";
}

export function selectJob(state: MutableShellState, index: number): void {
  state.jobOffset = clampIndex(index);
  state.target = "jobs";
}

export function isSelectionCommand(value: unknown): value is UIActionDispatch {
  return (
    typeof value === "object" &&
    value !== null &&
    "commandId" in value &&
    typeof value.commandId === "string" &&
    /^shell\.(nav|sidebar|tabs|jobs)\.select\.[0-2]$/u.test(value.commandId)
  );
}

function clampIndex(index: number): number {
  return Math.max(0, Math.min(2, Math.trunc(index)));
}
