import type { UIActionInput } from "@sytui/jsx";

export type ShellTarget = "navbar" | "sidebar" | "tabs" | "search" | "jobs" | "dialog";
export type FocusTraversalDirection = "next" | "previous";

export const MAX_SHELL_INPUT_CODE_POINTS = 256;
export const FOCUS_TRAVERSAL_COMMANDS: Readonly<Record<string, FocusTraversalDirection>> =
  Object.freeze({
    "shell.tabs.next": "next",
    "shell.tabs.previous": "previous",
  });

export type ShellInput = Extract<
  UIActionInput,
  { readonly kind: "keyboard" | "pointer" | "programmatic" }
>;

export interface MutableShellState {
  target: ShellTarget;
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  navbarIndex: number;
  sidebarIndex: number;
  tabIndex: number;
  jobOffset: number;
  searchValue: string;
  modalValue: string;
  statusMessage: string;
  dialogOpen: boolean;
  focusedNodeId: string | null;
  modalInvokerNodeId: string | null;
  revision: bigint;
}
