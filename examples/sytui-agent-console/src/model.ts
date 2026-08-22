import {
  createApp,
  createAppSource,
  createControllerSource,
  type SytuiActionHandlers,
  type SytuiApp,
  type SytuiAppOptions,
  type SytuiControllerSource,
  type UIActionContext,
  type UIElement,
} from "sytui";
import {
  ControllerSet,
  DialogController,
  ListController,
  TextInputController,
  TranscriptController,
  VirtualizationController,
  dispatchControllerAction,
} from "sytui/ui";
import { renderAgentConsoleView } from "./view.tsx";

export interface AgentConsoleState {
  readonly status: "ready" | "streaming" | "saved";
  readonly streamEntries: number;
  readonly selectedActivity: number;
  readonly paletteOpen: boolean;
}

export interface AgentConsoleControllers {
  readonly dialog: DialogController;
  readonly editor: TextInputController;
  readonly palette: ListController;
  readonly paletteQuery: TextInputController;
  readonly transcript: TranscriptController;
  readonly activity: VirtualizationController;
}

export interface AgentConsoleModel {
  readonly source: SytuiControllerSource<AgentConsoleState>;
  readonly actions: SytuiActionHandlers;
  readonly controllers: AgentConsoleControllers;
  readonly controllerSet: ControllerSet;
  readonly appendStreamChunk: (chunk: string) => void;
  readonly flushStream: () => void;
  readonly dispose: () => void;
}

export type AgentConsoleOptions = Omit<
  SytuiAppOptions<AgentConsoleState>,
  "actions" | "actionPolicy" | "source"
>;

export interface AgentConsoleApp {
  readonly app: SytuiApp<AgentConsoleState>;
  readonly model: AgentConsoleModel;
  readonly close: () => ReturnType<SytuiApp<AgentConsoleState>["close"]>;
}

const ACTIVITY_COUNT = 10_000;
const ACTIVITY_VIEWPORT_ROWS = 8;
const TRANSCRIPT_MAX_ENTRIES = 10_000;

const INITIAL_TRANSCRIPT = Object.freeze([
  Object.freeze({
    id: "welcome",
    content: "# agent console\n\nstream output stays bounded and inspectable",
    kind: "markdown" as const,
    role: "system" as const,
  }),
  Object.freeze({
    id: "bootstrap",
    content: "const ready = true;",
    kind: "code" as const,
    language: "typescript",
    role: "tool" as const,
  }),
]);

export function createAgentConsoleModel(): AgentConsoleModel {
  const controllers = createControllers();
  const controllerSet = new ControllerSet({
    dialog: controllers.dialog,
    editor: controllers.editor,
    palette: controllers.palette,
    paletteQuery: controllers.paletteQuery,
    transcript: controllers.transcript,
    activity: controllers.activity,
  });
  let disposed = false;

  const stateSource = createAppSource<AgentConsoleState>({
    initialState: {
      status: "ready",
      streamEntries: INITIAL_TRANSCRIPT.length,
      selectedActivity: 0,
      paletteOpen: false,
    },
    render: (state, context): UIElement => renderAgentConsoleView(state, controllers, context),
  });
  const source = createControllerSource({ controllers: controllerSet, source: stateSource });

  const update: StateUpdater = (updater) => {
    if (disposed) return;
    stateSource.updateState(updater);
  };
  const actions = createActions(controllers, update);
  const stream = createStreamHandlers(controllers, update, () => disposed);
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    disposeModel(source, controllerSet, controllers);
  };

  return Object.freeze({
    source,
    actions,
    controllers,
    controllerSet,
    appendStreamChunk: stream.appendStreamChunk,
    flushStream: stream.flushStream,
    dispose,
  });
}

function createControllers(): AgentConsoleControllers {
  return Object.freeze({
    dialog: new DialogController({ focusableIds: ["console.confirm", "console.cancel"] }),
    editor: new TextInputController({ value: "review the latest run", maxLength: 4_096 }),
    palette: new ListController({
      items: [
        { id: "command.open", label: "open run" },
        { id: "command.follow", label: "follow transcript" },
        { id: "command.save", label: "save note" },
      ],
    }),
    paletteQuery: new TextInputController({ maxLength: 256 }),
    transcript: new TranscriptController({
      entries: INITIAL_TRANSCRIPT,
      maxEntries: TRANSCRIPT_MAX_ENTRIES,
    }),
    activity: new VirtualizationController({
      itemCount: ACTIVITY_COUNT,
      viewportSize: ACTIVITY_VIEWPORT_ROWS,
      overscan: 2,
    }),
  });
}

type StateUpdater = (updater: (state: AgentConsoleState) => AgentConsoleState) => void;

function createActions(
  controllers: AgentConsoleControllers,
  update: StateUpdater,
): SytuiActionHandlers {
  return Object.freeze({
    "console.dialog.open": () => {
      requireController(controllers.dialog.open("console.dialog-open"));
      update((state) => ({ ...state, status: "ready" }));
    },
    "console.dialog.close": () => {
      requireController(controllers.dialog.close());
      update((state) => ({ ...state, status: "ready" }));
    },
    "dialog.close": () => {
      requireController(controllers.dialog.close());
      update((state) => ({ ...state, status: "ready" }));
    },
    "dialog.cancel": () => {
      requireController(controllers.dialog.close());
      update((state) => ({ ...state, status: "ready" }));
    },
    "console.dialog.confirm": () => {
      requireController(controllers.dialog.close());
      update((state) => ({ ...state, status: "saved" }));
    },
    "console.palette.open": () => {
      update((state) => ({ ...state, paletteOpen: true, status: "ready" }));
    },
    "console.palette.close": () => {
      update((state) => ({ ...state, paletteOpen: false, status: "ready" }));
    },
    "command-palette.execute": (context) => {
      const selected = requireController(dispatchControllerAction(controllers.palette, context));
      const commandId = selected.snapshot.items[selected.snapshot.activeIndex]?.id;
      update((state) => ({
        ...state,
        paletteOpen: false,
        status: commandId === "command.save" ? "saved" : "ready",
      }));
    },
    "editor.save": () => update((state) => ({ ...state, status: "saved" })),
    "editor.cancel": () => update((state) => ({ ...state, status: "ready" })),
    "editor.focus": (context) => focusEditor(controllers.editor, context),
    "input.focus": (context) => focusEditor(controllers.editor, context),
    "virtualization.scroll": (context) => {
      const result = dispatchControllerAction(controllers.activity, context, {
        delta: scrollDelta(context),
      });
      const snapshot = requireController(result).snapshot;
      updateActivityOffset(snapshot.offset, update);
    },
    "selection.previous": () => scrollActivity(controllers.activity, update, -1),
    "selection.next": () => scrollActivity(controllers.activity, update, 1),
    "selection.first": () => scrollActivityTo(controllers.activity, update, 0),
    "selection.last": () =>
      scrollActivityTo(controllers.activity, update, ACTIVITY_COUNT - ACTIVITY_VIEWPORT_ROWS),
    "selection.scroll": (context) =>
      scrollActivity(controllers.activity, update, scrollDelta(context)),
    "table.select": (context) => {
      const selected = tableSelectionOffset(context.actionId, controllers.activity.snapshot.offset);
      scrollActivityTo(controllers.activity, update, selected);
    },
  });
}

function scrollDelta(context: UIActionContext): number {
  if (context.inputRoute === "pointer") return 3;
  return context.key === "ArrowUp" ? -1 : 1;
}

function scrollActivity(
  controller: VirtualizationController,
  update: StateUpdater,
  delta: number,
): void {
  const result = controller.dispatch({
    kind: "command",
    commandId: "virtualization.scroll",
    amount: delta,
  });
  const snapshot = requireController(result).snapshot;
  updateActivityOffset(snapshot.offset, update);
}

function scrollActivityTo(
  controller: VirtualizationController,
  update: StateUpdater,
  offset: number,
): void {
  const snapshot = requireController(controller.scrollTo(offset));
  updateActivityOffset(snapshot.offset, update);
}

function updateActivityOffset(offset: number, update: StateUpdater): void {
  update((state) =>
    state.selectedActivity === offset ? state : { ...state, selectedActivity: offset },
  );
}

function tableSelectionOffset(actionId: string, currentOffset: number): number {
  const parsed = Number(actionId);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : currentOffset;
}

interface StreamHandlers {
  readonly appendStreamChunk: (chunk: string) => void;
  readonly flushStream: () => void;
}

function createStreamHandlers(
  controllers: AgentConsoleControllers,
  update: StateUpdater,
  isDisposed: () => boolean,
): StreamHandlers {
  let pendingStream = "";
  let nextStreamId = INITIAL_TRANSCRIPT.length;

  function appendStreamChunk(chunk: string): void {
    if (isDisposed() || chunk.length === 0) return;
    pendingStream += chunk;
    const lines = pendingStream.split("\n");
    pendingStream = lines.pop() ?? "";
    appendLines(lines);
  }

  function flushStream(): void {
    if (isDisposed() || pendingStream.length === 0) return;
    appendLines([pendingStream]);
    pendingStream = "";
  }

  function appendLines(lines: readonly string[]): void {
    if (lines.length === 0) return;
    const entries = lines.map((content) => {
      const id = `stream-${nextStreamId++}`;
      return {
        id,
        content,
        kind: content.trimStart().startsWith("```") ? ("code" as const) : ("markdown" as const),
        role: "assistant" as const,
      };
    });
    const appended = controllers.transcript.append(entries);
    requireController(appended);
    update((state) => ({
      ...state,
      status: "streaming",
      streamEntries: controllers.transcript.snapshot.entries.length,
    }));
  }

  return Object.freeze({ appendStreamChunk, flushStream });
}

function disposeModel(
  source: SytuiControllerSource<AgentConsoleState>,
  controllerSet: ControllerSet,
  controllers: AgentConsoleControllers,
): void {
  source.dispose();
  controllerSet.dispose();
  const ownedControllers = [
    controllers.dialog,
    controllers.editor,
    controllers.palette,
    controllers.paletteQuery,
    controllers.transcript,
    controllers.activity,
  ] as const;
  for (const controller of ownedControllers) {
    requireController(controller.dispose());
  }
}

export function createAgentConsoleApp(options: AgentConsoleOptions = {}): AgentConsoleApp {
  const model = createAgentConsoleModel();
  const app = createApp({
    ...options,
    actions: model.actions,
    inputBinding: options.inputBinding ?? {
      nodeId: 16n,
      controller: model.controllers.editor,
      multiline: true,
    },
    source: model.source,
  });
  return Object.freeze({
    app,
    model,
    close: async () => {
      try {
        return await app.close();
      } finally {
        model.dispose();
      }
    },
  });
}

function focusEditor(controller: TextInputController, _context: UIActionContext): void {
  const result = controller.dispatch({ kind: "command", commandId: "input.focus" });
  if (!result.ok) throw new Error(result.error.remedy);
}

function requireController<Value>(
  result:
    | Readonly<{ readonly ok: true; readonly value: Value }>
    | Readonly<{ readonly ok: false; readonly error: { readonly remedy: string } }>,
): Value {
  if (!result.ok) throw new Error(result.error.remedy);
  return result.value;
}

export { ACTIVITY_COUNT, TRANSCRIPT_MAX_ENTRIES };
