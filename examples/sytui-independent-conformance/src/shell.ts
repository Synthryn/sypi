import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type InteractionError,
} from "@sytui/core";
import {
  createActionRegistry,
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
const POINTER_ACTIONS = new Set([
  "shell.dialog.open",
  "shell.dialog.close",
  "shell.sidebar.activate",
  "shell.search.focus",
  "shell.jobs.activate",
]);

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
  readonly dialogOpen: boolean;
  readonly focusedNodeId: string | null;
  readonly revision: bigint;
}

export interface ShellDispatch {
  readonly target: ShellTarget;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic" | "text";
  readonly render: ShellRender;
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
  ) => ReturnType<typeof renderShell>;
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
  dialogOpen: boolean;
  modalInvokerNodeId: string | null;
  focusedNodeId: string | null;
  revision: bigint;
}

interface ShellHostController {
  readonly host: InputInteractionHost;
  readonly focus: FocusManager;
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
    dialogOpen: false,
    modalInvokerNodeId: null,
    focusedNodeId: null,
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

  const render = (viewport: Readonly<{ readonly columns: number; readonly rows: number }>) => {
    const result = renderShell(
      viewport,
      Object.freeze({ ...state, viewport: Object.freeze({ ...viewport }) }),
    );
    if (!result.ok) return result;
    state.viewport = Object.freeze({ ...viewport });
    current = result.value;
    const previousFocus = state.focusedNodeId;
    hostController.update(current);
    if (state.focusedNodeId !== previousFocus) {
      current = requireRender(state);
      hostController.update(current);
    }
    return result;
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
      state.focusedNodeId = current.targets.search;
    } else if (state.dialogOpen) {
      const next = appendInputText(state.modalValue, text);
      if (next === null) return failure(inputLimitError());
      state.modalValue = next;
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
    if (focusedTarget !== undefined) state.target = focusedTarget;
    return success(null);
  };

  const openModal = (): Promise<UIActionResult<ShellDispatch>> =>
    dispatch("navbar", { kind: "programmatic", commandId: "shell.dialog.open" });

  return Object.freeze({
    interaction: host,
    snapshot,
    render,
    dispatch,
    dispatchText,
    dispatchTerminal,
    settleTerminalInput,
    openModal,
  });
}

function registerActions(actions: UIActionRegistry, state: MutableShellState): void {
  const handlers: Readonly<Record<string, () => void>> = {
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
    },
    "shell.dialog.close": () => {
      state.dialogOpen = false;
      state.modalInvokerNodeId = null;
    },
    "shell.sidebar.next": () => {
      state.sidebarIndex = Math.min(2, state.sidebarIndex + 1);
    },
    "shell.sidebar.previous": () => {
      state.sidebarIndex = Math.max(0, state.sidebarIndex - 1);
    },
    "shell.sidebar.activate": () => undefined,
    "shell.tabs.next": () => {
      state.tabIndex = (state.tabIndex + 1) % 3;
    },
    "shell.tabs.previous": () => {
      state.tabIndex = (state.tabIndex + 2) % 3;
    },
    "shell.search.focus": () => undefined,
    "shell.jobs.next": () => {
      state.jobOffset = Math.min(2, state.jobOffset + 1);
    },
    "shell.jobs.previous": () => {
      state.jobOffset = Math.max(0, state.jobOffset - 1);
    },
    "shell.jobs.activate": () => undefined,
  };
  for (const [commandId, handler] of Object.entries(handlers)) {
    const registered = actions.register(commandId, () => {
      handler();
      state.revision += 1n;
    });
    if (!registered.ok) throw new Error(`${registered.error.code}:${commandId}`);
  }
}

function createHost(
  rendered: ShellRender,
  actions: UIActionRegistry,
  state: MutableShellState,
  queue: (task: Promise<UIActionResult<unknown>>) => void,
): ShellHostController {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager({ rootScopeId: "shell-host" });
  const hitTester = new HitTester();
  const commandTargets = new Map<
    string,
    Readonly<{ readonly nodeId: string; readonly commandId: string }>
  >();
  const registeredTargets = new Set<string>();
  let current = rendered;
  let rootRegistered = false;
  let modalRegistered = false;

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

  const update = (next: ShellRender): void => {
    current = next;
    for (const definition of commands.list()) {
      const unregistered = commands.unregister(definition.id);
      if (!unregistered.ok) throw new Error(unregistered.error.code);
    }
    commandTargets.clear();
    for (const nodeId of registeredTargets) {
      const unregistered = dispatcher.unregisterTarget(BigInt(nodeId));
      if (!unregistered.ok) throw new Error(unregistered.error.code);
    }
    registeredTargets.clear();

    registerSceneTargets(dispatcher, next);
    for (const node of next.scene.nodes) registeredTargets.add(node.id);
    registerSceneBindings(commands, commandTargets, next);
    const hitMap = hitTester.replace(next.hitRegions);
    if (!hitMap.ok) throw new Error(hitMap.error.code);

    if (!rootRegistered) {
      const rootScope = next.focusScopes.find((scope) => scope.id === "root");
      if (rootScope === undefined) throw new Error("missing root focus scope");
      const modalNodeIds = new Set(
        next.scene.nodes.filter((node) => node.props.kind === "overlay").map((node) => node.id),
      );
      const stableRootNodes = next.scene.nodes
        .filter(
          (node) =>
            isShellFocusableNode(node) &&
            !modalNodeIds.has(node.id) &&
            !next.focusScopes.some(
              (scope) => scope.id === "modal" && scope.nodeIds.includes(BigInt(node.id)),
            ),
        )
        .map((node) => BigInt(node.id));
      const rootNodeIds = uniqueNodeIds([...stableRootNodes, ...rootScope.nodeIds]);
      const registered = focus.registerScope({
        id: "root",
        nodeIds: rootNodeIds,
      });
      if (!registered.ok) throw new Error(registered.error.code);
      rootRegistered = true;
    }
    reconcileModalFocus(focus, next, state.modalInvokerNodeId, modalRegistered, (value) => {
      modalRegistered = value;
    });
    reconcileFocusedNode(focus, next, state);
  };

  update(rendered);
  return Object.freeze({ host, focus, update });
}

function registerSceneTargets(dispatcher: EventDispatcher, rendered: ShellRender): void {
  const parents = new Map<string, string>();
  for (const node of rendered.scene.nodes) {
    for (const childId of node.children) parents.set(childId, node.id);
  }
  for (const node of rendered.scene.nodes) {
    const id = BigInt(node.id);
    const region = rendered.hitRegions.find((candidate) => candidate.targetId === id);
    const registered = dispatcher.registerTarget({
      nodeId: id,
      parentId: parents.has(node.id) ? BigInt(parents.get(node.id) ?? "0") : null,
      layer: region?.layer ?? (node.props.kind === "overlay" ? "modal" : "content"),
      visible: region?.visible ?? true,
      pointerEvents: region?.pointerEvents ?? node.style.interaction.pointerEvents,
      focusable: isShellFocusableNode(node),
      disabled: node.style.interaction.disabled,
    });
    if (!registered.ok) throw new Error(registered.error.code);
  }
}

function registerSceneBindings(
  commands: CommandRegistry,
  commandTargets: Map<string, Readonly<{ readonly nodeId: string; readonly commandId: string }>>,
  rendered: ShellRender,
): void {
  for (const node of rendered.scene.nodes) {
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
      const pointerRoutes = POINTER_ACTIONS.has(binding.commandId)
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
        const registered = commands.register({
          id: commandId,
          title: binding.title,
          source,
          ...(targetId === undefined ? {} : { targetId }),
          keyboardRoutes: keyboardRoutes.map((route) => ({
            keys: route.keys.map((key) => ({ key: normalizeKey(key) })),
          })),
          pointerRoutes: routes,
        });
        if (!registered.ok) throw new Error(`${registered.error.code}:${commandId}`);
        commandTargets.set(
          commandId,
          Object.freeze({ nodeId: node.id, commandId: binding.commandId }),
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
}

function reconcileModalFocus(
  focus: FocusManager,
  rendered: ShellRender,
  modalInvokerNodeId: string | null,
  modalRegistered: boolean,
  setModalRegistered: (value: boolean) => void,
): void {
  const modal = rendered.focusScopes.find((scope) => scope.id === "modal" && scope.modal === true);
  const activeModal = focus.state.modalScopeIds.at(-1);
  if (
    rendered.scene.nodes.some(
      (node) => node.id === rendered.targets.dialog && !node.style.interaction.disabled,
    )
  ) {
    if (modal === undefined) throw new Error("missing modal focus scope");
    if (!modalRegistered) {
      const registered = focus.registerScope({
        ...modal,
        invokerId: modalInvokerNodeId === null ? null : BigInt(modalInvokerNodeId),
      });
      if (!registered.ok) throw new Error(registered.error.code);
      setModalRegistered(true);
    }
    if (activeModal === undefined) {
      const pushed = focus.pushModal(
        "modal",
        modalInvokerNodeId === null ? null : BigInt(modalInvokerNodeId),
      );
      if (!pushed.ok) throw new Error(pushed.error.code);
    }
    return;
  }
  if (activeModal === "modal") {
    const popped = focus.popModal();
    if (!popped.ok) throw new Error(popped.error.code);
  }
  if (modalRegistered) {
    const removed = focus.removeScope("modal");
    if (!removed.ok) throw new Error(removed.error.code);
    setModalRegistered(false);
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
  if (node !== undefined && isShellFocusableNode(node)) {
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
    (node.style.interaction.focusable || node.bindings.some((binding) => !binding.disabled))
  );
}

function uniqueNodeIds(nodeIds: readonly bigint[]): readonly bigint[] {
  const seen = new Set<string>();
  const result: bigint[] = [];
  for (const nodeId of nodeIds) {
    const key = nodeId.toString(10);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(nodeId);
  }
  return Object.freeze(result);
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
  } else if (focused === dialogId && state.dialogOpen) {
    const next = appendInputText(state.modalValue, text);
    if (next === null) return false;
    state.modalValue = next;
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
  if (focused === searchId) state.searchValue = removeLastCodePoint(state.searchValue);
  else if (focused === dialogId && state.dialogOpen)
    state.modalValue = removeLastCodePoint(state.modalValue);
  else return false;
  state.revision += 1n;
  return true;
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
  if (node?.style.interaction.focusable && !node.style.interaction.disabled) {
    state.focusedNodeId = nodeId;
  }
}

function normalizeActionInput(input: ShellInput): ShellInput {
  return input.kind === "keyboard" ? { ...input, key: normalizeKey(input.key) } : input;
}

function isTextInputTarget(target: ShellTarget): target is "search" | "dialog" {
  return target === "search" || target === "dialog";
}

function isTextInputKey(input: ShellInput): input is Extract<ShellInput, { kind: "keyboard" }> {
  return (
    input.kind === "keyboard" &&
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
