import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import { InputInteractionHost, type InputKeyEvent, type InputTextEvent } from "@sytui/host-node";
import { type UIActionRegistry, type UIActionResult } from "@sytui/jsx";
import type { SceneNode } from "@sytui/spec";

import { setStatus } from "./shell-errors.js";
import { appendInputText, removeLastGrapheme } from "./shell-input.js";
import type { ShellRender } from "./shell-renderer.js";
import { FOCUS_TRAVERSAL_COMMANDS, type MutableShellState } from "./shell-state.js";

export interface ShellHostController {
  readonly host: InputInteractionHost;
  readonly focus: FocusManager;
  readonly commit: (rendered: ShellRender) => void;
  readonly update: (rendered: ShellRender) => void;
}

export function createHost(
  rendered: ShellRender,
  actions: UIActionRegistry,
  state: MutableShellState,
  queue: (task: Promise<UIActionResult<unknown>>) => void,
): ShellHostController {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const commandTargets = new Map<
    string,
    Readonly<{ readonly nodeId: string; readonly commandId: string }>
  >();
  let current = rendered;

  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: (invocation) => {
      const target = commandTargets.get(invocation.commandId);
      if (target === undefined) return;
      if (invocation.inputRoute === "keyboard") {
        const direction = FOCUS_TRAVERSAL_COMMANDS[target.commandId];
        if (direction !== undefined) {
          const moved = focus.move(direction);
          if (!moved.ok) throw new Error(moved.error.code);
          if (focus.state.modalScopeIds.length > 0) return;
        }
      }
      if (target.commandId === "shell.dialog.open" && !state.dialogOpen) {
        state.modalInvokerNodeId = focus.state.focusedNodeId?.toString(10) ?? state.focusedNodeId;
      }
      queue(
        actions.dispatch(current.scene, target.nodeId, {
          kind: "programmatic",
          commandId: target.commandId,
        }),
      );
    },
    onResize: (event) => {
      state.viewport = Object.freeze({ columns: event.columns, rows: event.rows });
      state.revision += 1n;
    },
    onKey: (event) => applyHostKey(state, focus, current, event),
    onPaste: (event) => applyHostText(state, focus, current, event.text),
    onText: (event) => applyHostText(state, focus, current, event),
  });

  const stage = (next: ShellRender): void => {
    current = next;
    commandTargets.clear();
    for (const target of next.commandTargets) {
      commandTargets.set(
        target.commandId,
        Object.freeze({ nodeId: target.nodeId, commandId: target.actionId }),
      );
    }
  };

  const update = (next: ShellRender): void => {
    const replaced = host.replaceArtifacts(next.artifacts);
    if (!replaced.ok) throw new Error(replaced.error.code);
    stage(next);
    reconcileModalFocus(focus, next);
    reconcileFocusedNode(focus, next, state);
  };

  const commit = (next: ShellRender): void => {
    stage(next);
    reconcileModalFocus(focus, next);
    reconcileFocusedNode(focus, next, state);
  };

  update(rendered);
  return Object.freeze({ host, focus, commit, update });
}

function reconcileModalFocus(focus: FocusManager, rendered: ShellRender): void {
  const modal = rendered.focusScopes.find((scope) => scope.id === "modal" && scope.modal === true);
  const activeModal = focus.state.modalScopeIds.at(-1);
  if (
    rendered.scene.nodes.some(
      (node) => node.id === rendered.targets.dialog && !node.style.interaction.disabled,
    )
  ) {
    if (modal === undefined) throw new Error("missing modal focus scope");
    if (activeModal === undefined) {
      const pushed = focus.pushModal("modal", modal.invokerId);
      if (!pushed.ok) throw new Error(pushed.error.code);
    }
    return;
  }
}

function reconcileFocusedNode(
  focus: FocusManager,
  rendered: ShellRender,
  state: MutableShellState,
): void {
  if (focus.state.modalScopeIds.length > 0) {
    state.focusedNodeId = focus.state.focusedNodeId?.toString(10) ?? null;
    return;
  }
  const requested = state.focusedNodeId ?? rendered.targets[state.target];
  const node = rendered.scene.nodes.find((candidate) => candidate.id === requested);
  if (
    node !== undefined &&
    isShellFocusableNode(node) &&
    rendered.focusableNodeIds.includes(requested)
  ) {
    const focused = focus.focus(BigInt(requested));
    if (!focused.ok) throw new Error(focused.error.code);
  } else if (focus.state.focusedNodeId === null) {
    const first = rendered.focusScopes.find((scope) => scope.id === "root")?.nodeIds[0] ?? null;
    const focused = focus.focus(first);
    if (!focused.ok) throw new Error(focused.error.code);
  }
  state.focusedNodeId = focus.state.focusedNodeId?.toString(10) ?? null;
}

function isShellFocusableNode(node: SceneNode): boolean {
  return (
    !node.style.interaction.disabled &&
    (node.style.interaction.focusable ||
      (node.props.kind !== "text" && node.bindings.some((binding) => !binding.disabled)))
  );
}

function applyHostText(
  state: MutableShellState,
  focus: FocusManager,
  rendered: ShellRender,
  event: InputTextEvent | string,
): boolean {
  const focused = focus.state.focusedNodeId;
  if (focused === null) return false;
  const searchId = BigInt(rendered.targets.search);
  const dialogId = BigInt(rendered.targets.dialog);
  const text = typeof event === "string" ? event : event.text;
  if (text.length === 0) return false;
  if (focused === searchId) {
    const next = appendInputText(state.searchValue, text);
    if (next === null) {
      setStatus(state, "shell: input limit reached");
      return false;
    }
    state.searchValue = next;
    state.jobOffset = 0;
    state.statusMessage = "filter updated";
  } else if (focused === dialogId && state.dialogOpen) {
    const next = appendInputText(state.modalValue, text);
    if (next === null) {
      setStatus(state, "shell: input limit reached");
      return false;
    }
    state.modalValue = next;
    state.statusMessage = "note edited";
  } else return false;
  state.revision += 1n;
  return true;
}

function applyHostKey(
  state: MutableShellState,
  focus: FocusManager,
  rendered: ShellRender,
  event: InputKeyEvent,
): boolean {
  if (event.key !== "backspace" && event.key !== "delete") return false;
  const focused = focus.state.focusedNodeId;
  if (focused === null) return false;
  const searchId = BigInt(rendered.targets.search);
  const dialogId = BigInt(rendered.targets.dialog);
  if (event.key === "delete")
    return focused === searchId || (focused === dialogId && state.dialogOpen);
  if (focused === searchId) {
    const next = removeLastGrapheme(state.searchValue);
    if (next === state.searchValue) return false;
    state.searchValue = next;
  } else if (focused === dialogId && state.dialogOpen) {
    const next = removeLastGrapheme(state.modalValue);
    if (next === state.modalValue) return false;
    state.modalValue = next;
  } else return false;
  state.revision += 1n;
  return true;
}
