import type { RenderContext, SytuiInputAttachment, UIElement } from "sytui";
import {
  Button,
  CodeBlock,
  CommandPalette,
  Dialog,
  Editor,
  Markdown,
  Panel,
  Stack,
  StatusBar,
  Table,
  Text,
  Transcript,
  VirtualizedList,
  type TableColumn,
  type TableRow,
} from "sytui/ui";
import type { AgentConsoleControllers, AgentConsoleState } from "./model.ts";

const ACTIVITY_COUNT = 10_000;
const ACTIVITY_VIEWPORT_ROWS = 8;
const DEFAULT_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });

const TABLE_COLUMNS: readonly TableColumn[] = Object.freeze([
  Object.freeze({ id: "job", label: "job" }),
  Object.freeze({ id: "state", label: "state" }),
  Object.freeze({ id: "age", label: "age" }),
]);

const TABLE_ROWS: readonly TableRow[] = Object.freeze([
  Object.freeze({ id: 101n, cells: ["compile", "ready", "12s"], commandId: "table.select" }),
  Object.freeze({ id: 102n, cells: ["tests", "running", "8s"], commandId: "table.select" }),
  Object.freeze({ id: 103n, cells: ["release", "queued", "--"], commandId: "table.select" }),
  Object.freeze({ id: 104n, cells: ["docs", "ready", "3s"], commandId: "table.select" }),
]);

export function renderAgentConsoleView(
  state: AgentConsoleState,
  controllers: AgentConsoleControllers,
  context?: RenderContext,
): UIElement {
  const viewport = context?.viewport ?? DEFAULT_VIEWPORT;
  return Stack({
    id: 1n,
    label: "agent console",
    direction: "column",
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 }, overflow: "clip" } },
    children: [
      renderHeader(viewport),
      renderOutputPanel(state, controllers, viewport),
      renderConfirmationDialog(controllers),
      renderCommandPalette(state, controllers),
    ],
  });
}

function renderHeader(viewport: { readonly columns: number; readonly rows: number }): UIElement {
  return Stack({
    id: 2n,
    label: "console header",
    direction: "row",
    children: [
      Text({ id: 3n, text: "agent console", tone: "accent" }),
      Text({ id: 4n, text: `  ${viewport.columns}x${viewport.rows}`, tone: "muted" }),
      Button({
        id: 5n,
        label: "open command palette",
        commandId: "console.palette.open",
        children: Text({ text: "commands" }),
      }),
      Button({
        id: 6n,
        label: "open confirmation dialog",
        commandId: "console.dialog.open",
        children: Text({ text: "confirm" }),
      }),
    ],
  });
}

function renderOutputPanel(
  state: AgentConsoleState,
  controllers: AgentConsoleControllers,
  viewport: { readonly columns: number; readonly rows: number },
): UIElement {
  return Panel({
    id: 10n,
    label: "agent output",
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 }, overflow: "clip" } },
    children: [
      Markdown({
        id: 11n,
        label: "run summary",
        source: "**latest run** is ready\n\nstreaming output is retained by key",
      }),
      CodeBlock({
        id: 12n,
        label: "run command",
        language: "typescript",
        code: 'await run({\n  target: "release",\n});',
        maxLines: 5,
      }),
      Stack({
        direction: "row",
        style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
        children: [
          Stack({
            direction: "column",
            style: { layout: { width: { kind: "percent", basisPoints: 5_000 } } },
            children: [
              Table({
                id: 15n,
                label: "run jobs",
                columns: TABLE_COLUMNS,
                rows: TABLE_ROWS,
                controller: controllers.table,
                viewportColumns: Math.max(1, Math.floor(viewport.columns / 2)),
                navigation: true,
              }),
              controllers.editorRef.attach(
                Editor({
                  label: "run note",
                  placeholder: "write a note",
                  controller: controllers.editor,
                  height: 3,
                  saveCommandId: "editor.save",
                  cancelCommandId: "editor.cancel",
                }),
              ),
            ],
          }),
          Transcript({
            id: 13n,
            controller: controllers.transcript,
            label: "agent transcript",
            maxMaterialized: 24,
            followTail: true,
          }),
        ],
      }),
      VirtualizedList({
        id: 14n,
        source: activityDataSource(),
        viewport: { columns: Math.max(1, viewport.columns), rows: ACTIVITY_VIEWPORT_ROWS },
        controller: controllers.activity,
        label: "activity list",
        overscan: 2,
        renderItem: (item) => Text({ text: item }),
      }),
      StatusBar({
        id: 17n,
        label: "run status",
        items: [
          { id: 18n, label: "state", value: state.status, tone: "success" },
          { id: 19n, label: "entries", value: state.streamEntries, tone: "muted" },
          { id: 20n, label: "trimmed", value: state.streamTrimmed, tone: "muted" },
          { id: 21n, label: "rows", value: ACTIVITY_COUNT, tone: "muted" },
        ],
      }),
    ],
  });
}

function renderConfirmationDialog(controllers: AgentConsoleControllers): UIElement {
  return Dialog({
    id: 30n,
    label: "confirm run",
    description: "save the current run note",
    controller: controllers.dialog,
    dismissible: true,
    bindings: [
      {
        actionId: 31n,
        commandId: "dialog.close",
        title: "close confirmation dialog",
        keyboardRoutes: [{ keys: ["Escape"] }],
        pointerRoutes: [{ gesture: "context", button: "secondary" }],
      },
    ],
    children: Stack({
      direction: "column",
      children: [
        Text({ text: "save this note?" }),
        Button({
          id: 32n,
          label: "confirm save",
          commandId: "console.dialog.confirm",
          children: Text({ text: "save" }),
        }),
        Button({
          id: 33n,
          label: "cancel save",
          commandId: "dialog.close",
          children: Text({ text: "cancel" }),
        }),
      ],
    }),
  });
}

function renderCommandPalette(
  state: AgentConsoleState,
  controllers: AgentConsoleControllers,
): UIElement {
  const palette = CommandPalette({
    label: "command palette",
    description: "run a console command",
    open: state.paletteOpen,
    queryController: controllers.paletteQuery,
    controller: controllers.palette,
    closeCommandId: "console.palette.close",
    items: [
      { id: "command.open", label: "open run", commandId: "command-palette.execute" },
      { id: "command.follow", label: "follow transcript", commandId: "command-palette.execute" },
      { id: "command.save", label: "save note", commandId: "command-palette.execute" },
    ],
  });
  return attachPaletteQuery(palette, controllers.paletteQueryRef);
}

function attachPaletteQuery(element: UIElement, attachment: SytuiInputAttachment): UIElement {
  if (isPaletteQueryInput(element)) return attachment.attach(element);
  if (element.children.length === 0) return element;
  let changed = false;
  const children = element.children.map((child) => {
    const next = attachPaletteQuery(child, attachment);
    changed ||= next !== child;
    return next;
  });
  return changed ? Object.freeze({ ...element, children: Object.freeze(children) }) : element;
}

function isPaletteQueryInput(element: UIElement): boolean {
  if (element.kind !== "input") return false;
  const semantics = element.props.semantics;
  return isRecord(semantics) && semantics.name === "command search";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function activityDataSource(): {
  readonly count: number;
  readonly getKey: (index: number) => string;
  readonly getItem: (index: number) => string;
} {
  return {
    count: ACTIVITY_COUNT,
    getKey: (index) => `activity-${index}`,
    getItem: (index) => `activity ${index + 1}: worker ${index % 16} ready`,
  };
}
