import {
  createApp,
  createAppSource,
  createControllerSource,
  createInputRef,
  type SytuiInputAttachment,
  type SytuiInputClipboard,
  type SytuiInputKeyEvent,
  type SytuiInteractionOptions,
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
  TableController,
  TextInputController,
  TranscriptController,
  VirtualizationController,
  dispatchControllerAction,
} from "sytui/ui";
import { renderAgentConsoleView } from "./view.tsx";

export interface AgentConsoleState {
  readonly status: "ready" | "streaming" | "saved";
  readonly streamEntries: number;
  /** Number of older stream rows evicted by the bounded transcript store. */
  readonly streamTrimmed: number;
  readonly selectedActivity: number;
  readonly paletteOpen: boolean;
}

export interface AgentConsoleControllers {
  readonly dialog: DialogController;
  readonly editor: TextInputController;
  readonly editorRef: SytuiInputAttachment;
  readonly palette: ListController;
  readonly paletteQuery: TextInputController;
  readonly paletteQueryRef: SytuiInputAttachment;
  readonly table: TableController;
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
  "actions" | "actionPolicy" | "source" | "inputBinding" | "inputBindings"
> & {
  /** Application-owned clipboard bridge used by the focused editor. */
  readonly clipboard?: SytuiInputClipboard;
};

export interface AgentConsoleApp {
  readonly app: SytuiApp<AgentConsoleState>;
  readonly model: AgentConsoleModel;
  readonly close: () => ReturnType<SytuiApp<AgentConsoleState>["close"]>;
}

const ACTIVITY_COUNT = 10_000;
const ACTIVITY_VIEWPORT_ROWS = 8;
const TRANSCRIPT_MAX_ENTRIES = 10_000;
const MAX_PENDING_STREAM_BYTES = 1_000_000;
const MAX_PENDING_STREAM_CHUNKS = 4_096;
const STREAM_OVERFLOW_MARKER = `stream: line truncated after ${MAX_PENDING_STREAM_BYTES} bytes`;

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
    table: controllers.table,
    transcript: controllers.transcript,
    activity: controllers.activity,
  });
  let disposed = false;

  const stateSource = createAppSource<AgentConsoleState>({
    initialState: {
      status: "ready",
      streamEntries: INITIAL_TRANSCRIPT.length,
      streamTrimmed: 0,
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
    stream.dispose();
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
  const editor = new TextInputController({ value: "review the latest run", maxLength: 4_096 });
  const paletteQuery = new TextInputController({ maxLength: 256 });
  return Object.freeze({
    dialog: new DialogController({ focusableIds: ["console.confirm", "console.cancel"] }),
    editor,
    editorRef: createInputRef(editor, { multiline: true }),
    palette: new ListController({
      items: [
        { id: "command.open", label: "open run" },
        { id: "command.follow", label: "follow transcript" },
        { id: "command.save", label: "save note" },
      ],
    }),
    paletteQuery,
    paletteQueryRef: createInputRef(paletteQuery),
    table: new TableController({
      items: [
        { id: "101", label: "compile" },
        { id: "102", label: "tests" },
        { id: "103", label: "release" },
        { id: "104", label: "docs" },
      ],
    }),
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
      const selected = requireController(dispatchControllerAction(controllers.table, context));
      const item = selected.snapshot.items[selected.snapshot.activeIndex];
      const rowId = item === undefined ? undefined : Number(item.id);
      if (rowId !== undefined && Number.isSafeInteger(rowId)) {
        update((state) => ({ ...state, selectedActivity: rowId }));
      }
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

interface StreamHandlers {
  readonly appendStreamChunk: (chunk: string) => void;
  readonly flushStream: () => void;
  readonly dispose: () => void;
}

function createStreamHandlers(
  controllers: AgentConsoleControllers,
  update: StateUpdater,
  isDisposed: () => boolean,
): StreamHandlers {
  let pendingChunks: string[] = [];
  let pendingBytes = 0;
  let pendingTrailingHighSurrogate = false;
  let droppingLine = false;
  let nextStreamId = INITIAL_TRANSCRIPT.length;

  function appendStreamChunk(chunk: string): void {
    if (isDisposed() || chunk.length === 0) return;
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf("\n", start);
      if (newline < 0) {
        bufferPartial(chunk, start, chunk.length);
        return;
      }
      bufferPartial(chunk, start, newline);
      appendPendingLine();
      start = newline + 1;
    }
  }

  function flushStream(): void {
    if (isDisposed() || (pendingBytes === 0 && !droppingLine)) return;
    if (droppingLine) {
      resetPendingLine();
      return;
    }
    const content = pendingChunks.join("");
    clearPending();
    appendLines([content]);
  }

  function dispose(): void {
    resetPendingLine();
  }

  function appendLines(lines: readonly string[], role: "assistant" | "error" = "assistant"): void {
    if (lines.length === 0) return;
    const entries = lines.map((content) => {
      const id = `stream-${nextStreamId++}`;
      return {
        id,
        content,
        kind:
          role === "error"
            ? ("plain" as const)
            : isDiffLine(content)
              ? ("diff" as const)
              : content.trimStart().startsWith("```")
                ? ("code" as const)
                : ("markdown" as const),
        role,
      };
    });
    const appended = requireController(controllers.transcript.append(entries));
    update((state) => ({
      ...state,
      status: "streaming",
      streamEntries: appended.entries.length,
      streamTrimmed: appended.trimmed,
    }));
  }

  function bufferPartial(source: string, start: number, end: number): void {
    if (droppingLine || start >= end) return;
    const pairCorrection =
      pendingTrailingHighSurrogate && isLowSurrogate(source.charCodeAt(start)) ? 2 : 0;
    const remainingBytes = MAX_PENDING_STREAM_BYTES - pendingBytes;
    // Stop measuring once the bounded line cannot fit. The caller owns the
    // input chunk, so skipping its discarded suffix does not retain it here.
    const bytes = utf8ByteLength(source, start, end, remainingBytes + pairCorrection);
    const appendedBytes = bytes - pairCorrection;
    if (appendedBytes > remainingBytes) {
      markLineOverflow();
      return;
    }
    pendingChunks.push(source.slice(start, end));
    pendingBytes += appendedBytes;
    pendingTrailingHighSurrogate = isHighSurrogate(source.charCodeAt(end - 1));
    if (pendingChunks.length >= MAX_PENDING_STREAM_CHUNKS) {
      pendingChunks = [pendingChunks.join("")];
    }
  }

  function appendPendingLine(): void {
    if (droppingLine) {
      resetPendingLine();
      return;
    }
    const content = pendingChunks.join("");
    clearPending();
    appendLines([content]);
  }

  function clearPending(): void {
    pendingChunks = [];
    pendingBytes = 0;
    pendingTrailingHighSurrogate = false;
  }

  function resetPendingLine(): void {
    clearPending();
    droppingLine = false;
  }

  function markLineOverflow(): void {
    clearPending();
    droppingLine = true;
    appendLines([STREAM_OVERFLOW_MARKER], "error");
  }

  return Object.freeze({ appendStreamChunk, flushStream, dispose });
}

function isDiffLine(content: string): boolean {
  const line = content.trimStart();
  return (
    line.startsWith("diff --git ") ||
    line.startsWith("@@ ") ||
    line.startsWith("+++ ") ||
    line.startsWith("--- ") ||
    (line.startsWith("+") && !line.startsWith("+++")) ||
    (line.startsWith("-") && !line.startsWith("---"))
  );
}

function utf8ByteLength(
  value: string,
  start = 0,
  end = value.length,
  maxBytes = Number.POSITIVE_INFINITY,
): number {
  let bytes = 0;
  for (let index = start; index < end; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (
      isHighSurrogate(code) &&
      index + 1 < end &&
      isLowSurrogate(value.charCodeAt(index + 1))
    ) {
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
    if (bytes > maxBytes) return bytes;
  }
  return bytes;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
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
    controllers.table,
    controllers.transcript,
    controllers.activity,
  ] as const;
  for (const controller of ownedControllers) {
    requireController(controller.dispose());
  }
}

export function createAgentConsoleApp(options: AgentConsoleOptions = {}): AgentConsoleApp {
  const model = createAgentConsoleModel();
  const { clipboard, ...appOptions } = options;
  const app = createApp({
    ...appOptions,
    actions: model.actions,
    interactionOptions: createClipboardInteractionOptions(
      options.interactionOptions,
      model.controllers.editor,
      clipboard,
    ),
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

function createClipboardInteractionOptions(
  existing: SytuiInteractionOptions | undefined,
  controller: TextInputController,
  clipboard: SytuiInputClipboard | undefined,
): SytuiInteractionOptions | undefined {
  if (clipboard === undefined) return existing;
  const dispatch = (event: SytuiInputKeyEvent): boolean =>
    dispatchClipboardKey(controller, clipboard, event) ?? false;
  const onKey = (event: SytuiInputKeyEvent): boolean | void => {
    if (existing?.onKey?.(event) === true) return true;
    return dispatch(event);
  };
  return Object.freeze({
    ...existing,
    onKey,
    onKeyAsync: async (event: SytuiInputKeyEvent): Promise<boolean> => {
      const existingResult =
        existing?.onKeyAsync === undefined
          ? existing?.onKey?.(event)
          : await existing.onKeyAsync(event);
      if (existingResult === true) return true;
      return dispatch(event);
    },
  });
}

function dispatchClipboardKey(
  controller: TextInputController,
  clipboard: SytuiInputClipboard,
  event: SytuiInputKeyEvent,
): boolean | undefined {
  if (!controller.snapshot.focused || event.eventType === "release" || event.text !== undefined) {
    return undefined;
  }
  if (
    event.modifiers.includes("shift") ||
    event.modifiers.includes("alt") ||
    (!event.modifiers.includes("ctrl") && !event.modifiers.includes("meta"))
  ) {
    return undefined;
  }
  const key = (event.baseLayoutKey ?? event.shiftedKey ?? event.key).toLowerCase();
  if (key === "c") {
    const writer = clipboard.copy;
    if (writer === undefined) return undefined;
    const copy = controller.copy();
    if (!copy.ok) return false;
    try {
      return writer(copy.value) === true;
    } catch {
      return false;
    }
  }
  if (key !== "x") return undefined;
  const writer = clipboard.cut;
  if (writer === undefined) return undefined;
  let accepted = false;
  const cut = controller.cut((text) => {
    try {
      accepted = writer(text) === true;
    } catch {
      accepted = false;
    }
    return accepted;
  });
  return cut.ok ? accepted : false;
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

export { ACTIVITY_COUNT, MAX_PENDING_STREAM_BYTES, STREAM_OVERFLOW_MARKER, TRANSCRIPT_MAX_ENTRIES };
