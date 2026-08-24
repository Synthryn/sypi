import {
  createApp,
  createAppSource,
  createControllerSource,
  createInputRef,
  type runApp,
  type RenderContext,
  type SytuiActionHandlers,
  type SytuiApp,
  type SytuiAppOptions,
  type SytuiControllerSource,
  type SytuiInputAttachment,
  type UIActionContext,
  type UIElement,
} from "sytui";
import {
  AppShell,
  Button,
  Chart,
  cx,
  CodeBlock,
  Diff,
  Inspector,
  KeyboardLegend,
  List,
  LogViewer,
  Markdown,
  Navbar,
  Panel,
  Progress,
  RichText,
  Row,
  ScrollArea,
  Sidebar,
  SplitPane,
  Stack,
  StatusBar,
  Table,
  Tabs,
  Text,
  Transcript,
  Tree,
  VirtualizedList,
  type ChartPoint,
  type InspectorSection,
  type LogViewerEntry,
  type TableColumn,
  type TableRow,
  type TranscriptEntry,
  ComboboxController,
  ContextMenuController,
  DialogController,
  ListController,
  MenuController,
  TableController,
  TabsController,
  TextInputController,
  TranscriptController,
  VirtualizationController,
  dispatchControllerAction,
  type Controller,
  type ControllerSnapshot,
} from "sytui/ui";
import {
  renderControlPanels,
  renderOverlaySamples,
  renderResponsiveRecipe,
  renderThemePanel,
} from "./view-controls.ts";
import { createEditorController } from "./editor.ts";
import { SHOWCASE_THEME } from "./themes.ts";

export {
  SHOWCASE_LIGHT_THEME,
  SHOWCASE_NO_COLOR_THEME,
  SHOWCASE_THEME,
  SHOWCASE_THEMES,
} from "./themes.ts";

const VIEWPORT = Object.freeze({ columns: 80, rows: 32 });
const PROJECT_ITEMS = Object.freeze([
  Object.freeze({ id: "core", label: "core", description: "renderer and contracts" }),
  Object.freeze({ id: "ui", label: "ui", description: "public component catalogue" }),
  Object.freeze({ id: "docs", label: "docs", description: "examples and guides" }),
]);
const JOB_ROWS: readonly TableRow[] = Object.freeze([
  Object.freeze({ id: "compile", cells: ["compile", "ready", "12s"], commandId: "jobs.select" }),
  Object.freeze({ id: "tests", cells: ["tests", "running", "8s"], commandId: "jobs.select" }),
  Object.freeze({ id: "release", cells: ["release", "queued", "--"], commandId: "jobs.select" }),
]);
const JOB_COLUMNS: readonly TableColumn[] = Object.freeze([
  Object.freeze({ id: "name", label: "job" }),
  Object.freeze({ id: "state", label: "state" }),
  Object.freeze({ id: "age", label: "age" }),
]);
const TAB_ITEMS = Object.freeze([
  Object.freeze({ id: "overview", label: "overview", commandId: "tabs.select" }),
  Object.freeze({ id: "activity", label: "activity", commandId: "tabs.select" }),
  Object.freeze({ id: "tokens", label: "tokens", commandId: "tabs.select" }),
]);
const PALETTE_ITEMS = Object.freeze([
  Object.freeze({ id: "palette.toast", label: "show toast", commandId: "palette.execute" }),
  Object.freeze({ id: "palette.dialog", label: "open dialog", commandId: "palette.execute" }),
  Object.freeze({
    id: "palette.progress",
    label: "advance progress",
    commandId: "palette.execute",
  }),
]);
const CHART_POINTS: readonly ChartPoint[] = Object.freeze([
  Object.freeze({ id: "latency", label: "latency", value: 24, description: "milliseconds" }),
  Object.freeze({ id: "throughput", label: "throughput", value: 72, description: "events/sec" }),
  Object.freeze({ id: "coverage", label: "coverage", value: 91, description: "percent" }),
]);
const LOG_ENTRIES: readonly LogViewerEntry[] = Object.freeze([
  Object.freeze({ id: "log-1", timestamp: "12:04:01", level: "info", message: "frame committed" }),
  Object.freeze({ id: "log-2", timestamp: "12:04:02", level: "warn", message: "narrow viewport" }),
  Object.freeze({ id: "log-3", timestamp: "12:04:03", level: "error", message: "retry scheduled" }),
]);
const TRANSCRIPT_ENTRIES: readonly TranscriptEntry[] = Object.freeze([
  Object.freeze({
    id: "assistant-1",
    role: "assistant",
    kind: "markdown",
    content: "## streaming transcript\n\nThe same tree works at every width.",
  }),
  Object.freeze({
    id: "tool-1",
    role: "tool",
    kind: "code",
    language: "typescript",
    content: "render({ columns: 80 });",
  }),
]);
const TREE_ITEMS = Object.freeze([
  Object.freeze({
    id: "workspace",
    label: "workspace",
    expanded: true,
    children: Object.freeze([
      Object.freeze({ id: "packages", label: "packages", description: "14 packages" }),
      Object.freeze({ id: "examples", label: "examples", description: "showcase apps" }),
    ]),
  }),
  Object.freeze({ id: "tasks", label: "tasks", description: "release checklist" }),
]);

export interface ShowcaseState {
  readonly columns: number;
  readonly paletteOpen: boolean;
  readonly dialogOpen: boolean;
  readonly sampleDialogOpen: boolean;
  readonly sampleDrawerOpen: boolean;
  readonly drawerOpen: boolean;
  readonly toastOpen: boolean;
  readonly selectOpen: boolean;
  readonly comboOpen: boolean;
  readonly contextOpen: boolean;
  readonly popoverOpen: boolean;
  readonly treeExpanded: boolean;
  readonly switchOn: boolean;
  readonly radioOn: boolean;
  readonly checked: boolean;
  readonly progress: number;
  readonly status: "ready" | "saved" | "sent";
  readonly clipboard: string;
  readonly editorStatus: "selected" | "copied" | "cut" | "pasted" | "composing";
}

export interface ShowcaseControllers {
  readonly tabs: TabsController;
  readonly projects: ListController;
  readonly jobs: TableController;
  readonly palette: ListController;
  readonly paletteQuery: TextInputController;
  readonly displayName: TextInputController;
  readonly editor: TextInputController;
  readonly composer: TextInputController;
  readonly transcript: TranscriptController;
  readonly activity: VirtualizationController;
  readonly select: ListController;
  readonly combobox: ComboboxController;
  readonly contextMenu: ContextMenuController;
  readonly menu: MenuController;
  readonly dialog: DialogController;
}

type ShowcaseControllerMap = ShowcaseControllers &
  Readonly<Record<string, Controller<ControllerSnapshot>>>;

export interface ShowcaseModel {
  readonly source: SytuiControllerSource<ShowcaseState>;
  readonly controllers: ShowcaseControllers;
  readonly displayNameRef: SytuiInputAttachment;
  readonly actions: SytuiActionHandlers;
  readonly dispose: () => void;
}

export type ShowcaseOptions = Omit<
  SytuiAppOptions<ShowcaseState>,
  "actions" | "source" | "inputBinding" | "inputBindings"
>;

export interface ShowcaseApp {
  readonly app: SytuiApp<ShowcaseState>;
  readonly model: ShowcaseModel;
  readonly close: () => ReturnType<SytuiApp<ShowcaseState>["close"]>;
}

export function createShowcaseModel(): ShowcaseModel {
  const controllers = createControllers();
  const displayNameRef = createInputRef(controllers.displayName);
  const stateSource = createAppSource<ShowcaseState>({
    initialState: {
      columns: VIEWPORT.columns,
      paletteOpen: false,
      dialogOpen: false,
      sampleDialogOpen: false,
      sampleDrawerOpen: false,
      drawerOpen: false,
      toastOpen: false,
      selectOpen: false,
      comboOpen: false,
      contextOpen: false,
      popoverOpen: false,
      treeExpanded: true,
      switchOn: true,
      radioOn: false,
      checked: true,
      progress: 68,
      status: "ready",
      clipboard: "",
      editorStatus: "selected",
    },
    render: (state, context) => renderShowcase(state, controllers, displayNameRef, context),
  });
  const source = createControllerSource({ controllers, source: stateSource });
  const update = (updater: (state: ShowcaseState) => ShowcaseState): void =>
    stateSource.updateState(updater);
  const actions = createActions(controllers, update, () => stateSource.getSnapshot());
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    source.dispose();
    for (const controller of Object.values(controllers)) controller.dispose();
  };
  return Object.freeze({ source, controllers, displayNameRef, actions, dispose });
}

function createControllers(): ShowcaseControllerMap {
  return Object.freeze({
    tabs: new TabsController({ items: TAB_ITEMS.map(controllerItem), selectedIndex: 0 }),
    projects: new ListController({ items: PROJECT_ITEMS.map(controllerItem), selectedIndex: 0 }),
    jobs: new TableController({
      items: JOB_ROWS.map((row) =>
        controllerItem({ id: String(row.id), label: String(row.cells[0]) }),
      ),
    }),
    palette: new ListController({ items: PALETTE_ITEMS.map(controllerItem), selectedIndex: 0 }),
    paletteQuery: new TextInputController({ maxLength: 128 }),
    displayName: new TextInputController({ value: "showcase", maxLength: 128 }),
    editor: createEditorController(),
    composer: new TextInputController({ value: "Try a command", maxLength: 512 }),
    transcript: new TranscriptController({ entries: TRANSCRIPT_ENTRIES, maxEntries: 256 }),
    activity: new VirtualizationController({ itemCount: 10_000, viewportSize: 5, overscan: 2 }),
    select: new ListController({ items: ["dark", "light", "system"].map(controllerItem) }),
    combobox: new ComboboxController({ items: ["alpha", "beta", "gamma"].map(controllerItem) }),
    contextMenu: new ContextMenuController({ items: ["copy", "inspect"].map(controllerItem) }),
    menu: new MenuController({ items: ["open", "rename", "archive"].map(controllerItem) }),
    dialog: new DialogController({ focusableIds: ["showcase.confirm", "showcase.cancel"] }),
  });
}

function controllerItem(item: string | { readonly id: string; readonly label: string }): {
  readonly id: string;
  readonly label: string;
} {
  return typeof item === "string" ? { id: item, label: item } : { id: item.id, label: item.label };
}

function createActions(
  controllers: ShowcaseControllers,
  update: (updater: (state: ShowcaseState) => ShowcaseState) => void,
  read: () => ShowcaseState,
): SytuiActionHandlers {
  const select = (
    controller: ListController | TableController | TabsController,
    context: UIActionContext,
  ): void => {
    dispatchOrThrow(dispatchControllerAction(controller, context));
  };
  return Object.freeze({
    "tabs.select": (context) => select(controllers.tabs, context),
    "projects.select": (context) => select(controllers.projects, context),
    "jobs.select": (context) => select(controllers.jobs, context),
    "selection.previous": (context) => select(controllers.tabs, context),
    "selection.next": (context) => select(controllers.tabs, context),
    "selection.first": (context) => select(controllers.tabs, context),
    "selection.last": (context) => select(controllers.tabs, context),
    "palette.execute": (context) => {
      select(controllers.palette, context);
      const item = controllers.palette.snapshot.items[controllers.palette.snapshot.activeIndex];
      update((state) => ({
        ...state,
        paletteOpen: false,
        dialogOpen: item?.id === "palette.dialog" ? true : state.dialogOpen,
        toastOpen: item?.id === "palette.toast" ? true : state.toastOpen,
        progress:
          item?.id === "palette.progress" ? Math.min(100, state.progress + 8) : state.progress,
      }));
    },
    "showcase.palette.open": () => update((state) => ({ ...state, paletteOpen: true })),
    "showcase.palette.close": () => update((state) => ({ ...state, paletteOpen: false })),
    "showcase.dialog.open": () => {
      dispatchOrThrow(controllers.dialog.open("showcase.open"));
      update((state) => ({ ...state, dialogOpen: true }));
    },
    "showcase.dialog.close": () => closeDialog(controllers.dialog, update),
    "showcase.sample-dialog.open": () => update((state) => ({ ...state, sampleDialogOpen: true })),
    "showcase.sample-dialog.close": () =>
      update((state) => ({ ...state, sampleDialogOpen: false })),
    "showcase.sample-drawer.open": () => update((state) => ({ ...state, sampleDrawerOpen: true })),
    "showcase.sample-drawer.close": () =>
      update((state) => ({ ...state, sampleDrawerOpen: false })),
    "showcase.confirm": () => {
      closeDialog(controllers.dialog, update);
      update((state) => ({ ...state, status: "saved" }));
    },
    "showcase.cancel": () => closeDialog(controllers.dialog, update),
    "showcase.toast.open": () => update((state) => ({ ...state, toastOpen: true })),
    "showcase.toast.close": () => update((state) => ({ ...state, toastOpen: false })),
    "showcase.drawer.open": () => update((state) => ({ ...state, drawerOpen: true })),
    "showcase.drawer.close": () => update((state) => ({ ...state, drawerOpen: false })),
    "showcase.popover.open": () => update((state) => ({ ...state, popoverOpen: true })),
    "showcase.popover.close": () => update((state) => ({ ...state, popoverOpen: false })),
    "showcase.select.open": () => update((state) => ({ ...state, selectOpen: true })),
    "showcase.select.close": () => update((state) => ({ ...state, selectOpen: false })),
    "showcase.select.select": (context) => {
      select(controllers.select, context);
      update((state) => ({ ...state, selectOpen: false }));
    },
    "showcase.combo.open": () => {
      dispatchOrThrow(controllers.combobox.setOpen(true));
      update((state) => ({ ...state, comboOpen: true }));
    },
    "showcase.combo.close": () => {
      dispatchOrThrow(controllers.combobox.setOpen(false));
      update((state) => ({ ...state, comboOpen: false }));
    },
    "showcase.combo.select": (context) => {
      select(controllers.combobox, context);
      update((state) => ({ ...state, comboOpen: false }));
    },
    "showcase.context.open": () => {
      dispatchOrThrow(controllers.contextMenu.setOpen(true));
      update((state) => ({ ...state, contextOpen: true }));
    },
    "showcase.context.close": () => {
      dispatchOrThrow(controllers.contextMenu.setOpen(false));
      update((state) => ({ ...state, contextOpen: false }));
    },
    "showcase.context.select": (context) => {
      select(controllers.contextMenu, context);
      update((state) => ({ ...state, contextOpen: false }));
    },
    "showcase.menu.select": (context) => select(controllers.menu, context),
    "showcase.tree.toggle": () =>
      update((state) => ({ ...state, treeExpanded: !state.treeExpanded })),
    "showcase.switch.toggle": () => update((state) => ({ ...state, switchOn: !state.switchOn })),
    "showcase.radio.select": () => update((state) => ({ ...state, radioOn: true })),
    "showcase.checkbox.toggle": () => update((state) => ({ ...state, checked: !state.checked })),
    "showcase.form.submit": () => update((state) => ({ ...state, status: "saved" })),
    ...createEditorActions(controllers, update, read),
    "composer.submit": () => update((state) => ({ ...state, status: "sent" })),
    "composer.cancel": () => update((state) => ({ ...state, status: "ready" })),
    "showcase.progress": () =>
      update((state) => ({ ...state, progress: Math.min(100, state.progress + 5) })),
    "virtualization.scroll": (context) => {
      dispatchOrThrow(
        dispatchControllerAction(controllers.activity, context, {
          delta: context.inputRoute === "pointer" ? 3 : 1,
        }),
      );
    },
  });
}

function createEditorActions(
  controllers: ShowcaseControllers,
  update: (updater: (state: ShowcaseState) => ShowcaseState) => void,
  read: () => ShowcaseState,
): SytuiActionHandlers {
  return Object.freeze({
    "showcase.editor.select": () => {
      dispatchOrThrow(controllers.editor.setSelection(0, "Select this".length));
      update((state) => ({ ...state, editorStatus: "selected" }));
    },
    "showcase.editor.copy": () => {
      const clipboard = dispatchOrThrow(controllers.editor.copy());
      update((state) => ({ ...state, clipboard, editorStatus: "copied" }));
    },
    "showcase.editor.cut": () => {
      let clipboard = "";
      dispatchOrThrow(
        controllers.editor.cut((selectedText) => {
          clipboard = selectedText;
          return true;
        }),
      );
      update((state) => ({ ...state, clipboard, editorStatus: "cut" }));
    },
    "showcase.editor.paste": () => {
      const clipboard = read().clipboard;
      dispatchOrThrow(controllers.editor.paste(clipboard.length > 0 ? clipboard : "pasted text"));
      update((state) => ({ ...state, editorStatus: "pasted" }));
    },
    "showcase.editor.ime.start": () => {
      if (controllers.editor.snapshot.composition === null) {
        dispatchOrThrow(controllers.editor.startComposition("かな"));
      }
      update((state) => ({ ...state, editorStatus: "composing" }));
    },
    "showcase.editor.ime.update": () => {
      if (controllers.editor.snapshot.composition === null) {
        dispatchOrThrow(controllers.editor.startComposition("かな文字"));
      } else {
        dispatchOrThrow(controllers.editor.updateComposition("かな文字"));
      }
      update((state) => ({ ...state, editorStatus: "composing" }));
    },
    "showcase.editor.ime.end": () => {
      if (controllers.editor.snapshot.composition !== null) {
        dispatchOrThrow(controllers.editor.endComposition());
      }
      update((state) => ({ ...state, editorStatus: "pasted" }));
    },
    "showcase.editor.save": () => update((state) => ({ ...state, status: "saved" })),
    "showcase.editor.cancel": () => {
      if (controllers.editor.snapshot.composition !== null) {
        dispatchOrThrow(controllers.editor.cancelComposition());
      }
      update((state) => ({ ...state, editorStatus: "selected" }));
    },
  });
}

function closeDialog(
  controller: DialogController,
  update: (updater: (state: ShowcaseState) => ShowcaseState) => void,
): void {
  dispatchOrThrow(controller.close());
  update((state) => ({ ...state, dialogOpen: false }));
}

function dispatchOrThrow<T>(
  result:
    | Readonly<{ readonly ok: true; readonly value: T }>
    | Readonly<{ readonly ok: false; readonly error: { readonly remedy: string } }>,
): T {
  if (!result.ok) throw new Error(result.error.remedy);
  return result.value;
}

export function createShowcaseApp(options: ShowcaseOptions = {}): ShowcaseApp {
  const model = createShowcaseModel();
  const app = createApp({
    ...options,
    actions: model.actions,
    source: model.source,
    theme: options.theme ?? SHOWCASE_THEME,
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

export async function runShowcase(
  options: ShowcaseOptions = {},
): Promise<Awaited<ReturnType<typeof runApp>>> {
  const showcase = createShowcaseApp(options);
  try {
    return await showcase.app.run();
  } finally {
    await showcase.close();
  }
}

function renderShowcase(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  displayNameRef: SytuiInputAttachment,
  context?: RenderContext,
): UIElement {
  const columns = context?.viewport.columns ?? state.columns;
  return AppShell({
    id: "showcase",
    label: "sytui showcase",
    columns,
    navbar: renderNavbar(columns),
    sidebar: renderSidebar(state, controllers),
    sidebarLabel: "catalogue navigation",
    sidebarWidth: 23,
    sidebarNarrowMode: "drawer",
    sidebarOpen: state.drawerOpen,
    sidebarToggleCommandId: "showcase.drawer.open",
    sidebarCloseCommandId: "showcase.drawer.close",
    statusBar: renderStatusBar(state, columns),
    children: renderMain(state, controllers, displayNameRef, columns),
    className: cx("col bg-canvas fg-text", columns < 40 && "overflow-clip"),
  });
}

function renderNavbar(columns: number): UIElement {
  const paletteButton = Button({
    id: "showcase.palette-button",
    label: "open command palette",
    commandId: "showcase.palette.open",
    bindings: [
      {
        commandId: "showcase.palette.open",
        title: "open command palette",
        keyboardRoutes: [{ keys: ["Control+K", "P"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ],
    className: cx("bg-surface", "focus:bg-focus"),
    children: Text({ text: "palette" }),
  });
  return Navbar({
    label: "showcase navigation",
    className: cx("row", "gap-1", "bg-raised"),
    children:
      columns < 40
        ? [Text({ text: "SyTUI showcase", className: "fg-accent bold" }), paletteButton]
        : [
            Text({ text: "SyTUI showcase", className: "fg-accent bold" }),
            Text({ text: `${columns} columns`, className: "fg-muted" }),
            paletteButton,
            navigationButton(
              "showcase.dialog-button",
              "open confirmation dialog",
              "showcase.dialog.open",
              "dialog",
            ),
            navigationButton(
              "showcase.sample-dialog-button",
              "open dialog sample",
              "showcase.sample-dialog.open",
              "sample",
            ),
            navigationButton(
              "showcase.sample-drawer-button",
              "open drawer sample",
              "showcase.sample-drawer.open",
              "drawer",
            ),
            navigationButton("showcase.toast-button", "show toast", "showcase.toast.open", "toast"),
          ],
  });
}

function navigationButton(id: string, label: string, commandId: string, text: string): UIElement {
  return Button({ id, label, commandId, children: Text({ text }) });
}

function renderSidebar(state: ShowcaseState, controllers: ShowcaseControllers): UIElement {
  return Sidebar({
    label: "catalogue navigation",
    className: cx("col", "gap-1", "p-1", "bg-surface"),
    children: [
      Text({ text: "surfaces", className: "fg-heading bold" }),
      List({
        label: "projects",
        items: PROJECT_ITEMS.map((item) => ({
          ...item,
          commandId: "projects.select",
        })),
        selectedId: selectedControllerId(controllers.projects),
        controller: controllers.projects,
        maxVisibleItems: 3,
        className: cx("col", "gap-1", "selected:bg-selection", "focus-within:border-focus"),
      }),
      Tree({
        label: "workspace tree",
        items: TREE_ITEMS.map((item) => ({
          ...item,
          expanded: item.id === "workspace" ? state.treeExpanded : false,
          toggleCommandId: "showcase.tree.toggle",
        })),
        selectedId: "packages",
        maxVisibleItems: 6,
      }),
      Button({
        label: "open navigation drawer",
        commandId: "showcase.drawer.open",
        children: Text({ text: "open rail" }),
      }),
    ],
  });
}

function renderStatusBar(state: ShowcaseState, columns: number): UIElement {
  return StatusBar({
    label: "showcase status",
    compact: columns < 40,
    items: [
      { id: "status.state", label: "state", value: state.status, tone: "success" },
      { id: "status.progress", label: "progress", value: `${state.progress}%`, tone: "accent" },
      {
        id: "status.mode",
        label: "mode",
        value: columns < 40 ? "compact" : "wide",
        tone: "muted",
      },
    ],
  });
}

function renderMain(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  displayNameRef: SytuiInputAttachment,
  columns: number,
): UIElement {
  const activeTab = selectedControllerId(controllers.tabs) ?? "overview";
  return Stack({
    label: "showcase content",
    direction: "column",
    gap: 1,
    className: cx("col", "gap-1", "p-1", "overflow-clip"),
    children: [
      Tabs({
        label: "showcase sections",
        items: TAB_ITEMS.map((item) => ({
          ...item,
          panel: Text({ text: `${item.label} section`, className: "fg-muted" }),
        })),
        activeId: activeTab,
        controller: controllers.tabs,
        className: cx("row", "gap-1", "p-1", "bg-surface", "selected:bg-selection"),
      }),
      renderResponsiveRecipe(columns),
      renderThemePanel(),
      renderControlPanels(state, controllers, displayNameRef, columns),
      renderDataPanels(state, controllers, columns),
      renderContentPanels(controllers),
      renderOverlaySamples(state, controllers),
      KeyboardLegend({
        label: "showcase shortcuts",
        items: [
          { label: "change tab", keys: ["left", "right"] },
          { label: "command palette", keys: ["Control+K", "P"] },
          { label: "activate", keys: ["enter"] },
          { label: "close overlay", keys: ["escape"] },
        ],
        className: cx("col", "gap-1", "p-1", "bg-surface"),
      }),
    ],
  });
}

function renderDataPanels(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  columns: number,
): UIElement {
  const activitySource = {
    count: 10_000,
    getKey: (index: number): string => `activity-${index}`,
    getItem: (index: number): string => `activity ${index + 1}: worker ${index % 8} ready`,
  };
  return SplitPane({
    id: "data-split",
    label: "data surfaces",
    columns,
    rows: 12,
    splitRatio: 0.55,
    minPaneSize: 12,
    gap: 1,
    primaryLabel: "records",
    secondaryLabel: "telemetry",
    panes: [
      Panel({
        label: "records",
        className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
        children: [
          Text({ text: "records", className: "fg-heading bold" }),
          Table({
            label: "job table",
            columns: JOB_COLUMNS,
            rows: JOB_ROWS,
            selectedId: selectedControllerId(controllers.jobs),
            controller: controllers.jobs,
            viewportColumns: columns,
            navigation: true,
            className: "col gap-1",
          }),
          VirtualizedList({
            label: "activity stream",
            source: activitySource,
            viewport: { columns, rows: 5 },
            controller: controllers.activity,
            overscan: 2,
            renderItem: (item) => Text({ text: item, className: "fg-muted" }),
          }),
          ScrollArea({
            label: "activity scroll area",
            controller: controllers.activity,
            children: Text({ text: "wheel or arrow keys scroll the activity window" }),
          }),
        ],
      }),
      Panel({
        label: "telemetry",
        className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
        children: [
          Chart({ label: "runtime chart", points: CHART_POINTS, columns, valueSuffix: "ms" }),
          Inspector({
            label: "run inspector",
            columns,
            items: [
              { id: "revision", label: "revision", value: "0.5", essential: true },
              { id: "memory", label: "memory", value: "12 MB" },
              { id: "token", label: "token", value: "hidden", sensitive: true },
            ],
            sections: INSPECTOR_SECTIONS,
          }),
          Progress({
            label: "release progress",
            value: state.progress,
            columns,
            className: "fg-accent",
          }),
        ],
      }),
    ],
  });
}

const INSPECTOR_SECTIONS: readonly InspectorSection[] = Object.freeze([
  Object.freeze({
    id: "limits",
    label: "limits",
    description: "bounded runtime budgets",
    items: Object.freeze([
      Object.freeze({ id: "nodes", label: "scene nodes", value: 4096 }),
      Object.freeze({ id: "depth", label: "scene depth", value: 256 }),
    ]),
  }),
]);

function renderContentPanels(controllers: ShowcaseControllers): UIElement {
  return Row({
    label: "content surfaces",
    gap: 1,
    className: "row gap-1",
    children: [
      Panel({
        label: "rich content",
        className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
        children: [
          Markdown({
            label: "markdown preview",
            source: "# Markdown\n\n**bold** and _emphasis_ stay terminal-native.",
            streaming: true,
          }),
          RichText({
            label: "styled status line",
            runs: [
              { text: "frame ", className: "fg-muted" },
              { text: "committed", className: "fg-success bold" },
              { text: " · 42ms", tone: "accent" },
            ],
          }),
          CodeBlock({
            label: "typescript example",
            language: "typescript",
            code: "const surface = render({ columns: 80 });",
            maxLines: 3,
          }),
          Diff({
            label: "change preview",
            before: "const ready = false;\n",
            after: "const ready = true;\n",
            columns: 80,
            maxLines: 6,
          }),
        ],
      }),
      Panel({
        label: "streaming content",
        className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
        children: [
          Transcript({
            label: "assistant transcript",
            controller: controllers.transcript,
            maxMaterialized: 4,
            followTail: true,
          }),
          LogViewer({
            label: "runtime log",
            entries: LOG_ENTRIES,
            columns: 80,
            maxMaterialized: 4,
          }),
        ],
      }),
    ],
  });
}

function selectedControllerId(
  controller: ListController | TableController | TabsController,
): string | undefined {
  const item = controller.snapshot.items[controller.snapshot.activeIndex];
  return item?.id;
}
