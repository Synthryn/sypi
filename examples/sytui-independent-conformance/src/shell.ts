import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type InteractionError,
  type InteractionInput,
} from "@sytui/core";
import {
  createActionRegistry,
  type UIActionError,
  type UIActionInput,
  type UIActionRegistry,
  type UIActionResult,
} from "@sytui/jsx";
import { InputInteractionHost, type InputParserEvent, type InputTextEvent } from "@sytui/host-node";
import type { SceneSnapshot } from "@sytui/spec";

import { renderShell, type ShellRender } from "./shell-renderer.js";

export type ShellTarget = "navbar" | "sidebar" | "tabs" | "search" | "jobs" | "dialog";
const TARGETS: readonly ShellTarget[] = ["navbar", "sidebar", "tabs", "search", "jobs", "dialog"];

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
  revision: bigint;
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
    revision: 1n,
  };
  const actions = createActionRegistry();
  registerActions(actions, state);
  let current = requireRender(state);
  let pending: Promise<UIActionResult<unknown>>[] = [];
  let host = createHost(current, actions, state, (task) => pending.push(task));

  const snapshot = (): ShellSnapshot => Object.freeze({ ...state });

  const rerender = (): ShellRender => {
    current = requireRender(state);
    host = createHost(current, actions, state, (task) => pending.push(task));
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
    host = createHost(current, actions, state, (task) => pending.push(task));
    return result;
  };

  const dispatch = async (
    target: ShellTarget,
    input: ShellInput,
  ): Promise<UIActionResult<ShellDispatch>> => {
    state.target = target;
    if (
      input.kind === "keyboard" &&
      input.key.length === 1 &&
      (target === "search" || target === "dialog")
    ) {
      const text = dispatchText(target, input.key);
      if (!text.ok) return text;
      return text;
    }
    const nodeId = current.targets[target];
    const result = await actions.dispatch(current.scene, nodeId, input);
    if (!result.ok) return result;
    const updated = rerender();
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
    if (target === "search") state.searchValue += text;
    else if (state.dialogOpen) state.modalValue += text;
    else return failure(missingModalError());
    state.revision += 1n;
    const updated = rerender();
    return success({ target, commandId: "input.insert", inputRoute: "text", render: updated });
  };

  const dispatchTerminal = async (
    event: InputParserEvent,
  ): Promise<UIActionResult<ShellTerminalDispatch>> => {
    pending = [];
    const result = host.dispatch(event);
    if (!result.ok) return hostFailure(result.error);
    const tasks = pending;
    pending = [];
    const actionResults = await Promise.all(tasks);
    const failed = actionResults.find((candidate) => !candidate.ok);
    if (failed !== undefined && !failed.ok) return failure(failed.error);
    const updated = rerender();
    return success({ route: result.value.route, render: updated, event });
  };

  const openModal = (): Promise<UIActionResult<ShellDispatch>> =>
    dispatch("navbar", { kind: "programmatic", commandId: "shell.dialog.open" });

  return Object.freeze({ snapshot, render, dispatch, dispatchText, dispatchTerminal, openModal });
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
      state.dialogOpen = true;
      state.modalValue = state.searchValue;
    },
    "shell.dialog.close": () => {
      state.dialogOpen = false;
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
): InputInteractionHost {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const nodeIds = TARGETS.map((target) => BigInt(rendered.targets[target]));
  const scope = focus.registerScope({ id: "shell", nodeIds });
  if (!scope.ok) throw new Error(scope.error.code);
  for (const target of TARGETS) {
    const id = BigInt(rendered.targets[target]);
    const node = rendered.scene.nodes.find(
      (candidate) => candidate.id === rendered.targets[target],
    );
    if (node === undefined) throw new Error(`missing target ${target}`);
    const registered = dispatcher.registerTarget({
      nodeId: id,
      parentId: null,
      layer: target === "dialog" ? "modal" : "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: node.style.interaction.disabled,
    });
    if (!registered.ok) throw new Error(registered.error.code);
    const listener = dispatcher.addListener(id, "target", (event) => {
      const input = interactionToAction(event.input);
      if (input !== null) queue(actions.dispatch(rendered.scene, String(id), input));
    });
    if (!listener.ok) throw new Error(listener.error.code);
    registerKeyboardCommands(commands, node, id);
  }
  const focused = focus.focus(BigInt(rendered.targets[state.target]));
  if (!focused.ok) throw new Error(focused.error.code);
  const hitMap = hitTester.replace(
    rendered.hitRegions.map((region) => ({
      targetId: BigInt(region.targetId),
      ownerId: BigInt(region.ownerId),
      rect: { column: region.column, row: region.row, width: region.width, height: region.height },
      layer: region.layer,
      paintOrder: region.paintOrder,
      visible: region.visible,
      pointerEvents: region.pointerEvents,
      disabled: region.disabled,
    })),
  );
  if (!hitMap.ok) throw new Error(hitMap.error.code);
  return new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onResize: (event) => {
      state.viewport = Object.freeze({ columns: event.columns, rows: event.rows });
      state.revision += 1n;
    },
    onText: (event) => applyHostText(state, focus, rendered, event),
  });
}

function registerKeyboardCommands(
  commands: CommandRegistry,
  node: SceneSnapshot["nodes"][number],
  id: bigint,
): void {
  for (const binding of node.bindings) {
    if (binding.disabled || binding.keyboardRoutes.length === 0) continue;
    const registered = commands.register({
      id: binding.commandId,
      title: binding.title,
      source: "focused-component",
      targetId: id,
      keyboardRoutes: binding.keyboardRoutes.map((route) => ({
        keys: route.keys.map((key) => ({ key })),
      })),
    });
    if (!registered.ok && registered.error.code !== "interaction-command-invalid") {
      throw new Error(registered.error.code);
    }
  }
}

function applyHostText(
  state: MutableShellState,
  focus: FocusManager,
  rendered: ShellRender,
  event: InputTextEvent,
): void {
  const focused = focus.state.focusedNodeId;
  if (focused === null) return;
  const searchId = BigInt(rendered.targets.search);
  const dialogId = BigInt(rendered.targets.dialog);
  if (focused === searchId) state.searchValue += event.text;
  else if (focused === dialogId && state.dialogOpen) state.modalValue += event.text;
  else return;
  state.revision += 1n;
}

function interactionToAction(input: InteractionInput): UIActionInput | null {
  if (input.kind === "keyboard") {
    const key = input.sequence[0];
    if (key === undefined) return null;
    return { kind: "keyboard", key: key.key, modifiers: key.modifiers };
  }
  if (input.kind === "pointer") {
    return { kind: "pointer", gesture: input.gesture, button: input.button };
  }
  if (input.kind === "wheel") {
    return { kind: "pointer", gesture: "scroll", button: null };
  }
  return { kind: "programmatic", commandId: input.commandId };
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
