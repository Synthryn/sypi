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

import { renderShell } from "./shell-renderer.js";

export type ShellTarget = "navbar" | "sidebar" | "tabs" | "search" | "jobs" | "dialog";

export interface ShellSnapshot {
  readonly target: ShellTarget;
  readonly navbar: SelectionSnapshot;
  readonly sidebar: SelectionSnapshot;
  readonly tabs: SelectionSnapshot;
  readonly search: TextInputSnapshot;
  readonly jobs: VirtualizationSnapshot;
  readonly dialog: DialogSnapshot;
  readonly modalInput: TextInputSnapshot;
}

export interface ShellDispatch {
  readonly target: ShellTarget;
  readonly commandId: string;
  readonly changed: boolean;
  readonly activated: boolean;
  readonly snapshot:
    | SelectionSnapshot
    | TextInputSnapshot
    | VirtualizationSnapshot
    | DialogSnapshot;
}

export interface ShellDemo {
  readonly snapshot: () => ShellSnapshot;
  readonly dispatch: (
    target: ShellTarget,
    input: ControllerInput,
  ) => ControllerResult<ShellDispatch>;
  readonly openModal: () => ControllerResult<DialogSnapshot>;
  readonly render: (
    viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  ) => ReturnType<typeof renderShell>;
}

export function createShellDemo(): ShellDemo {
  const navbar = new MenuController({
    items: [
      { id: "overview", label: "overview" },
      { id: "runs", label: "runs" },
      { id: "settings", label: "settings" },
    ],
    loop: true,
  });
  const sidebar = new MenuController({
    items: [
      { id: "workspace", label: "workspace" },
      { id: "components", label: "components" },
      { id: "docs", label: "docs" },
    ],
  });
  const tabs = new TabsController({
    items: [
      { id: "summary", label: "summary" },
      { id: "activity", label: "activity" },
      { id: "output", label: "output" },
    ],
    loop: true,
  });
  const search = new TextInputController({ maxLength: 80 });
  const modalInput = new TextInputController({ maxLength: 120 });
  const jobs = new VirtualizationController({ itemCount: 5, viewportSize: 3, overscan: 1 });
  const dialog = new DialogController({
    focusableIds: ["dialog.input", "dialog.confirm", "dialog.cancel"],
  });
  let target: ShellTarget = "tabs";

  const snapshot = (): ShellSnapshot =>
    Object.freeze({
      target,
      navbar: navbar.snapshot,
      sidebar: sidebar.snapshot,
      tabs: tabs.snapshot,
      search: search.snapshot,
      jobs: jobs.snapshot,
      dialog: dialog.snapshot,
      modalInput: modalInput.snapshot,
    });

  const dispatch = (
    nextTarget: ShellTarget,
    input: ControllerInput,
  ): ControllerResult<ShellDispatch> => {
    target = nextTarget;
    switch (nextTarget) {
      case "navbar": {
        const result = navbar.dispatch(input);
        if (!result.ok) return failure(result.error);
        if (
          result.value.activated &&
          navbar.snapshot.items[navbar.snapshot.activeIndex]?.id === "runs"
        ) {
          const opened = openModal();
          if (!opened.ok) return failure(opened.error);
        }
        return success({ target, ...result.value });
      }
      case "sidebar":
        return selectionDispatch(target, sidebar.dispatch(input));
      case "tabs":
        return selectionDispatch(target, tabs.dispatch(input));
      case "search":
        return inputDispatch(target, search.dispatch(input));
      case "jobs":
        return virtualizationDispatch(target, jobs.dispatch(input));
      case "dialog":
        return dialogDispatch(input);
    }
  };

  const openModal = (): ControllerResult<DialogSnapshot> => {
    const opened = dialog.open("navbar.runs");
    if (!opened.ok) return opened;
    target = "dialog";
    const copied = modalInput.setValue(search.snapshot.value);
    if (!copied.ok) return failure(copied.error);
    const focused = modalInput.dispatch({ kind: "command", commandId: "input.focus" });
    if (!focused.ok) return failure(focused.error);
    return opened;
  };

  return Object.freeze({
    snapshot,
    dispatch,
    openModal,
    render: (viewport: Readonly<{ readonly columns: number; readonly rows: number }>) =>
      renderShell(viewport, snapshot()),
  });

  function dialogDispatch(input: ControllerInput): ControllerResult<ShellDispatch> {
    if (!dialog.snapshot.open && isActivation(input)) {
      const opened = openModal();
      if (!opened.ok) return failure(opened.error);
      return success({
        target,
        commandId: "dialog.open",
        changed: true,
        activated: true,
        snapshot: opened.value,
      });
    }
    if (dialog.snapshot.open && !isDialogCommand(input)) {
      const edited = modalInput.dispatch(input);
      if (!edited.ok) return failure(edited.error);
      return success({ target, ...edited.value });
    }
    const result = dialog.dispatch(input);
    if (!result.ok) return failure(result.error);
    return success({ target, ...result.value });
  }
}

function selectionDispatch(
  target: ShellTarget,
  result: ControllerResult<{
    readonly commandId: string;
    readonly changed: boolean;
    readonly activated: boolean;
    readonly snapshot: SelectionSnapshot;
  }>,
): ControllerResult<ShellDispatch> {
  if (!result.ok) return failure(result.error);
  return success({ target, ...result.value });
}

function inputDispatch(
  target: ShellTarget,
  result: ControllerResult<{
    readonly commandId: string;
    readonly changed: boolean;
    readonly activated: boolean;
    readonly snapshot: TextInputSnapshot;
  }>,
): ControllerResult<ShellDispatch> {
  if (!result.ok) return failure(result.error);
  return success({ target, ...result.value });
}

function virtualizationDispatch(
  target: ShellTarget,
  result: ControllerResult<{
    readonly commandId: string;
    readonly changed: boolean;
    readonly activated: boolean;
    readonly snapshot: VirtualizationSnapshot;
  }>,
): ControllerResult<ShellDispatch> {
  if (!result.ok) return failure(result.error);
  return success({ target, ...result.value });
}

function failure<Value>(error: ControllerError): ControllerResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function success<Value>(value: Value): ControllerResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function isActivation(input: ControllerInput): boolean {
  return (
    (input.kind === "keyboard" && (input.key === "Enter" || input.key === " ")) ||
    (input.kind === "pointer" && input.gesture === "activate") ||
    (input.kind === "command" && input.commandId === "dialog.open")
  );
}

function isDialogCommand(input: ControllerInput): boolean {
  if (input.kind === "keyboard") return input.key === "Escape" || input.key === "Tab";
  if (input.kind === "pointer") return input.gesture === "activate";
  return input.commandId.startsWith("dialog.");
}
