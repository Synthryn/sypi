import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  segmentUnicode,
  type InteractionError,
} from "@sytui/core";
import {
  createActionRegistry,
  type UIActionDispatch,
  type UIActionError,
  type UIActionInput,
  type UIActionRegistry,
  type UIActionResult,
} from "@sytui/jsx";
import {
  InputInteractionHost,
  type InputKeyEvent,
  type InputInteractionReceipt,
  type InputParserEvent,
  type InputTextEvent,
} from "@sytui/host-node";
import type { SceneNode } from "@sytui/spec";

import { renderShell, type ShellRender } from "./shell-renderer.js";

export type ShellTarget = "navbar" | "sidebar" | "tabs" | "search" | "jobs" | "dialog";
type FocusTraversalDirection = "next" | "previous";
const MAX_SHELL_INPUT_CODE_POINTS = 256;
const FOCUS_TRAVERSAL_COMMANDS: Readonly<Record<string, FocusTraversalDirection>> = Object.freeze({
  "shell.tabs.next": "next",
  "shell.tabs.previous": "previous",
});
type ShellInput = Extract<
  UIActionInput,
  { readonly kind: "keyboard" | "pointer" | "programmatic" }
>;

export interface ShellSnapshot {
  readonly target: ShellTarget;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly navbarIndex: number;
  readonly sidebarIndex: number;
  readonly tabIndex: number;
  readonly jobOffset: number;
  readonly searchValue: string;
  readonly modalValue: string;
  readonly statusMessage: string;
  readonly dialogOpen: boolean;
  readonly focusedNodeId: string | null;
  readonly modalInvokerNodeId: string | null;
  readonly revision: bigint;
}

export interface ShellDispatch {
  readonly target: ShellTarget;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic" | "text";
  readonly render: ShellRender;
}

export interface ShellRenderOptions {
  /** Keep interaction registries unchanged until TerminalApp commits the frame. */
  readonly publishInteraction?: boolean;
}

export interface ShellTerminalDispatch {
  readonly route: string;
  readonly render: ShellRender;
  readonly event: InputParserEvent;
}

export interface ShellDemo {
  /** The one interaction host used by direct dispatch and TerminalApp. */
  readonly interaction: InputInteractionHost;
  readonly snapshot: () => ShellSnapshot;
  readonly render: (
    viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
    options?: ShellRenderOptions,
  ) => ReturnType<typeof renderShell>;
  /** Publish callback metadata after TerminalApp accepts the matching frame. */
  readonly commitRender: (rendered: ShellRender) => void;
  readonly dispatch: (
    target: ShellTarget,
    input: ShellInput,
  ) => Promise<UIActionResult<ShellDispatch>>;
  readonly dispatchText: (
    target: "search" | "dialog",
    text: string,
  ) => UIActionResult<ShellDispatch>;
  readonly dispatchTerminal: (
    event: InputParserEvent,
  ) => Promise<UIActionResult<ShellTerminalDispatch>>;
  /** Wait for commands routed by an already-dispatched TerminalApp batch. */
  readonly settleTerminalInput: (
    events?: readonly InputInteractionReceipt[],
  ) => Promise<UIActionResult<null>>;
  readonly openModal: () => Promise<UIActionResult<ShellDispatch>>;
}

interface MutableShellState {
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

interface ShellHostController {
  readonly host: InputInteractionHost;
  readonly focus: FocusManager;
  readonly commit: (rendered: ShellRender) => void;
  readonly update: (rendered: ShellRender) => void;
}

export function createShellDemo(): ShellDemo {
  const state: MutableShellState = {
    target: "tabs",
    viewport: { columns: 80, rows: 24 },
    navbarIndex: 0,
    sidebarIndex: 0,
    tabIndex: 0,
    jobOffset: 0,
    searchValue: "",
    modalValue: "",
    statusMessage: "ready",
    dialogOpen: false,
    focusedNodeId: null,
    modalInvokerNodeId: null,
    revision: 1n,
  };
  const actions = createActionRegistry();
  registerActions(actions, state);
  let current = requireRender(state);
  let pending: Promise<UIActionResult<unknown>>[] = [];
  const hostController = createHost(current, actions, state, (task) => pending.push(task));
  const host = hostController.host;

  const snapshot = (): ShellSnapshot => Object.freeze({ ...state });

  const rerender = (): ShellRender => {
    current = requireRender(state);
    const previousFocus = state.focusedNodeId;
    hostController.update(current);
    if (state.focusedNodeId !== previousFocus) {
      current = requireRender(state);
      hostController.update(current);
    }
    return current;
  };

  const render = (
    viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
    options: ShellRenderOptions = {},
  ) => {
    const result = renderShell(
      viewport,
      Object.freeze({ ...state, viewport: Object.freeze({ ...viewport }) }),
    );
    if (!result.ok) return result;
    state.viewport = Object.freeze({ ...viewport });
    const previousFocus = state.focusedNodeId;
    if (options.publishInteraction !== false) {
      hostController.update(result.value);
      if (state.focusedNodeId !== previousFocus) {
        current = requireRender(state);
        hostController.update(current);
      }
    }
    return result;
  };

  const commitRender = (rendered: ShellRender): void => {
    hostController.commit(rendered);
  };

  const dispatch = async (
    target: ShellTarget,
    input: ShellInput,
  ): Promise<UIActionResult<ShellDispatch>> => {
    state.target = target;
    focusRequestedTarget(state, current, target);
    const normalizedInput = normalizeActionInput(input);
    const focusDirection = focusTraversalDirection(normalizedInput);
    if (
      !state.dialogOpen &&
      normalizedInput.kind === "programmatic" &&
      normalizedInput.commandId === "shell.dialog.open"
    ) {
      state.modalInvokerNodeId = state.focusedNodeId;
    }
    const nodeId = current.targets[target];
    const result = await actions.dispatch(current.scene, nodeId, normalizedInput);
    if (!result.ok) {
      if (
        result.error.code !== "action-not-found" ||
        !isTextInputTarget(target) ||
        !isTextInputKey(normalizedInput)
      ) {
        return result;
      }
      const text = dispatchText(target, normalizedInput.key);
      if (!text.ok) return text;
      return text;
    }
    let updated = rerender();
    if (focusDirection !== null) {
      const moved = hostController.focus.move(focusDirection);
      if (!moved.ok) return hostFailure(moved.error);
      state.focusedNodeId = moved.value?.toString(10) ?? null;
      updated = rerender();
    }
    return success({
      target,
      commandId: result.value.commandId,
      inputRoute: result.value.inputRoute,
      render: updated,
    });
  };

  const dispatchText = (
    target: "search" | "dialog",
    text: string,
  ): UIActionResult<ShellDispatch> => {
    if (text.length === 0 || text.length > 256) {
      return failure({
        code: "action-invalid-input",
        operation: "shell.text",
        expected: ["a bounded non-empty text value"],
        received: [String(text.length)],
        remedy: "send a bounded text event",
        redacted: true,
      });
    }
    state.target = target;
    if (target === "search") {
      const next = appendInputText(state.searchValue, text);
      if (next === null) return failure(inputLimitError());
      state.searchValue = next;
      state.jobOffset = 0;
      state.statusMessage = "filter updated";
      state.focusedNodeId = current.targets.search;
    } else if (state.dialogOpen) {
      const next = appendInputText(state.modalValue, text);
      if (next === null) return failure(inputLimitError());
      state.modalValue = next;
      state.statusMessage = "note edited";
      state.focusedNodeId = current.targets.dialog;
    } else return failure(missingModalError());
    state.revision += 1n;
    const updated = rerender();
    return success({ target, commandId: "input.insert", inputRoute: "text", render: updated });
  };

  const dispatchTerminal = async (
    event: InputParserEvent,
  ): Promise<UIActionResult<ShellTerminalDispatch>> => {
    pending = [];
    const normalizedEvent = normalizeParserEvent(event);
    const result = host.dispatch(normalizedEvent);
    if (!result.ok) return hostFailure(result.error);
    const settled = await settleTerminalInput();
    if (!settled.ok) return settled;
    const updated = rerender();
    return success({ route: result.value.route, render: updated, event: normalizedEvent });
  };

  const settleTerminalInput = async (
    _events: readonly InputInteractionReceipt[] = [],
  ): Promise<UIActionResult<null>> => {
    const tasks = pending;
    pending = [];
    const actionResults = await Promise.all(tasks);
    const failed = actionResults.find((candidate) => !candidate.ok);
    if (failed !== undefined && !failed.ok) return failure(failed.error);
    state.focusedNodeId = hostController.focus.state.focusedNodeId?.toString(10) ?? null;
    const focusedTarget = (
      Object.entries(current.targets) as readonly (readonly [ShellTarget, string])[]
    ).find(([, nodeId]) => nodeId === state.focusedNodeId)?.[0];
    const selectionHandled = actionResults.some(
      (candidate) => candidate.ok && isSelectionCommand(candidate.value),
    );
    if (focusedTarget !== undefined && !selectionHandled) state.target = focusedTarget;
    return success(null);
  };

  const openModal = (): Promise<UIActionResult<ShellDispatch>> =>
    dispatch("navbar", { kind: "programmatic", commandId: "shell.dialog.open" });

  return Object.freeze({
    interaction: host,
    snapshot,
    render,
    commitRender,
    dispatch,
    dispatchText,
    dispatchTerminal,
    settleTerminalInput,
    openModal,
  });
}

function registerActions(actions: UIActionRegistry, state: MutableShellState): void {
  const handlers: Record<string, () => void> = {
    "shell.nav.next": () => {
      state.navbarIndex = (state.navbarIndex + 1) % 3;
    },
    "shell.nav.previous": () => {
      state.navbarIndex = (state.navbarIndex + 2) % 3;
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

function selectSidebar(state: MutableShellState, index: number): void {
  state.sidebarIndex = index;
  state.target = "sidebar";
}

function selectTabs(state: MutableShellState, index: number): void {
  state.tabIndex = index;
  state.target = "tabs";
}

function selectJob(state: MutableShellState, index: number): void {
  state.jobOffset = index;
  state.target = "jobs";
}

function isSelectionCommand(value: unknown): value is UIActionDispatch {
  return (
    typeof value === "object" &&
    value !== null &&
    "commandId" in value &&
    typeof value.commandId === "string" &&
    /^shell\.(sidebar|tabs|jobs)\.select\.[0-2]$/u.test(value.commandId)
  );
}

function createHost(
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
    if (next === null) return false;
    state.searchValue = next;
    state.jobOffset = 0;
    state.statusMessage = "filter updated";
  } else if (focused === dialogId && state.dialogOpen) {
    const next = appendInputText(state.modalValue, text);
    if (next === null) return false;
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
  if (focused === searchId) state.searchValue = removeLastGrapheme(state.searchValue);
  else if (focused === dialogId && state.dialogOpen)
    state.modalValue = removeLastGrapheme(state.modalValue);
  else return false;
  state.revision += 1n;
  return true;
}

function removeLastGrapheme(value: string): string {
  const segmented = segmentUnicode({ text: value });
  if (!segmented.ok) return removeLastCodePoint(value);
  const last = segmented.value.clusters.at(-1);
  return last === undefined ? "" : value.slice(0, last.sourceStart);
}

function removeLastCodePoint(value: string): string {
  const codePoints = Array.from(value);
  codePoints.pop();
  return codePoints.join("");
}

function appendInputText(current: string, incoming: string): string | null {
  const next = `${current}${incoming}`;
  const codePoints = Array.from(next);
  if (codePoints.length > MAX_SHELL_INPUT_CODE_POINTS) return null;
  return next;
}

function focusRequestedTarget(
  state: MutableShellState,
  rendered: ShellRender,
  target: ShellTarget,
): void {
  const nodeId = rendered.targets[target];
  const node = rendered.scene.nodes.find((candidate) => candidate.id === nodeId);
  if (
    node !== undefined &&
    node.style.interaction.focusable &&
    !node.style.interaction.disabled &&
    rendered.focusableNodeIds.includes(nodeId)
  ) {
    state.focusedNodeId = nodeId;
  }
}

function normalizeActionInput(input: ShellInput): ShellInput {
  if (input.kind !== "keyboard" || input.key === undefined) return input;
  return { ...input, key: normalizeKey(input.key) };
}

function isTextInputTarget(target: ShellTarget): target is "search" | "dialog" {
  return target === "search" || target === "dialog";
}

function isTextInputKey(
  input: ShellInput,
): input is Extract<ShellInput, { kind: "keyboard" }> & { readonly key: string } {
  return (
    input.kind === "keyboard" &&
    typeof input.key === "string" &&
    input.key.length === 1 &&
    (input.modifiers ?? []).every((modifier) => modifier === "shift")
  );
}

function focusTraversalDirection(input: ShellInput): FocusTraversalDirection | null {
  if (input.kind !== "keyboard") return null;
  if (input.key === "tab") return "next";
  if (input.key === "backtab") return "previous";
  return null;
}

function normalizeParserEvent(event: InputParserEvent): InputParserEvent {
  return event.type === "key" ? Object.freeze({ ...event, key: normalizeKey(event.key) }) : event;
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

function requireRender(state: MutableShellState): ShellRender {
  const result = renderShell(state.viewport, Object.freeze({ ...state }));
  if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  return result.value;
}

function success<Value>(value: Value): UIActionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: UIActionError): UIActionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function hostFailure<Value>(error: InteractionError): UIActionResult<Value> {
  return failure({
    code: "action-handler-failed",
    operation: error.operation,
    expected: error.expected,
    received: error.received,
    remedy: error.remedy,
    redacted: true,
  });
}

function missingModalError() {
  return {
    code: "action-invalid-input" as const,
    operation: "shell.text",
    expected: ["an open dialog"],
    received: ["closed"],
    remedy: "open the dialog before entering modal text",
    redacted: true as const,
  };
}

function inputLimitError() {
  return {
    code: "action-invalid-input" as const,
    operation: "shell.text",
    expected: [`at most ${MAX_SHELL_INPUT_CODE_POINTS} characters`],
    received: ["input exceeds the limit"],
    remedy: "send a shorter text value",
    redacted: true as const,
  };
}
