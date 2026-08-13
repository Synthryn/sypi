import {
  ActionBar,
  BoardShell,
  createPickerTheme,
  ListDetail,
  type ActionBarAction,
  type ActionBarInvocation,
  type Component,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ListDetailPane,
  type ListDetailSelection,
  type SettingsRouteRegistration,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type CancelClaim,
  getKeybindings,
  wrapTextWithAnsi,
  type PointerIntent,
  type RenderContext,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";

import {
  BROWSER_RUNTIMES,
  browserRuntimeDefinition,
  normalizeBrowserRuntimeChain,
  type BrowserRuntimeDefinition,
  type BrowserRuntimeId,
} from "./browser-catalog.ts";
import type {
  BrowserInstallProgress,
  BrowserRuntimeManager,
  BrowserRuntimeStatus,
} from "./browser-install.ts";
import {
  browserActionLines,
  browserDetailLines,
  type BoardMode,
  type Fg,
  stateColor,
  stateLabel,
} from "./browser-settings-support.ts";

interface DirectSettingsHost {
  readonly foreground: Fg;
  requestRender(): void;
  close(): void;
}

interface DirectSettingsRoute extends SettingsRouteRegistration {
  readonly content: (ctx: ExtensionCommandContext, host: DirectSettingsHost) => BrowserRuntimeBoard;
}

interface BrowserRuntimeBoardOptions {
  readonly ctx: ExtensionCommandContext;
  readonly foreground: Fg;
  readonly requestRender: () => void;
  readonly close: () => void;
  readonly runtimes: BrowserRuntimeManager;
  readonly crawl4aiInstalled: () => boolean;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

export function browserFallbacksFromSettings(value: unknown): readonly BrowserRuntimeId[] {
  return normalizeBrowserRuntimeChain(asRecord(value)?.["browserFallbacks"]);
}

export function browserFallbackSummary(chain: readonly BrowserRuntimeId[]): string {
  if (chain.length === 0) return "plain HTTP only";
  return `${chain.length} enabled`;
}

function createInputLayer(onKey: (data: string) => void): TuiInputLayer {
  return {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") onKey(event.data);
    },
  };
}

type BrowserBoardAction = "primary" | "toggle" | "earlier" | "later" | "remove";

interface BrowserBoardActionState {
  readonly enabledIndex: number;
  readonly enabledCount: number;
  readonly ready: boolean;
  readonly removable: boolean;
  readonly selectedEnabled: boolean;
  readonly state: BrowserRuntimeStatus["state"];
}

class BrowserRuntimeSurface implements Component {
  private current: ListDetail<BrowserRuntimeId>;
  private disposed = false;

  constructor(current: ListDetail<BrowserRuntimeId>) {
    this.current = current;
  }

  get inputLayer(): TuiInputLayer {
    return this.current.inputLayer;
  }

  get cancelClaim(): CancelClaim {
    return this.current.cancelClaim;
  }

  get pointerPolicy() {
    return this.current.pointerPolicy;
  }

  get activePane(): ListDetailPane {
    return this.current.activePane;
  }

  replace(next: ListDetail<BrowserRuntimeId>): void {
    if (this.disposed) {
      next.dispose();
      return;
    }
    const previous = this.current;
    this.current = next;
    previous.dispose();
  }

  setActivePane(pane: ListDetailPane): boolean {
    return this.current.setActivePane(pane);
  }

  handleInput(data: string): void {
    this.current.handleInput(data);
  }

  render(width: number, context?: RenderContext): string[] {
    return this.current.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.current.renderViewport(width, rows, context);
  }

  invalidate(): void {
    this.current.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.current.dispose();
  }
}

export class BrowserRuntimeBoard implements Component {
  private readonly ctx: ExtensionCommandContext;
  private readonly fg: Fg;
  private readonly requestRender: () => void;
  private readonly closeBoard: () => void;
  private readonly runtimes: BrowserRuntimeManager;
  private readonly crawl4aiInstalled: () => boolean;
  private selectedId: BrowserRuntimeId;
  private chain: BrowserRuntimeId[];
  private mode: BoardMode = "browse";
  private confirmAction: 0 | 1 = 0;
  private progress: BrowserInstallProgress | undefined;
  private result = "";
  private controller: AbortController | undefined;
  private viewportRows = 30;
  private readonly runtimeSurface: BrowserRuntimeSurface;
  private readonly actions: ActionBar<BrowserBoardAction, BrowserBoardActionState>;
  private readonly shell: BoardShell;

  readonly inputLayer = createInputLayer((data) => this.handleInput(data));
  readonly cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => this.mode !== "browse" || this.runtimeSurface.activePane === "detail",
    settle: (gesture) => this.handleInput(gesture.data),
  };

  constructor(options: BrowserRuntimeBoardOptions) {
    this.ctx = options.ctx;
    this.fg = options.foreground;
    this.requestRender = options.requestRender;
    this.closeBoard = options.close;
    this.runtimes = options.runtimes;
    this.crawl4aiInstalled = options.crawl4aiInstalled;
    this.chain = [...browserFallbacksFromSettings(this.ctx.readScopedSettings("web"))];
    this.selectedId = this.chain[0] ?? BROWSER_RUNTIMES[0]?.id ?? "system-chrome";
    this.runtimeSurface = new BrowserRuntimeSurface(this.createRuntimeList("list"));
    this.actions = new ActionBar({
      actions: this.browserActions(),
      getState: () => this.actionState(),
      onAction: (invocation) => this.invokeAction(invocation),
      onCancel: () => this.closeBoard(),
      regionIdPrefix: "browser-runtime-action",
      legend: (_state, width) =>
        width >= 58
          ? "up/down move · enter/click action · space enable · shift+up/down order · r remove · tab details · esc back"
          : "up/down · enter/click · space · shift+up/down · r · tab · esc",
      theme: {
        action: (text) => this.fg("text", text),
        focused: (text) => this.fg("accent", text),
        disabled: (text) => this.fg("dim", text),
        legend: (text) => this.fg("dim", text),
      },
    });
    this.shell = new BoardShell({
      title: this.fg("accent", "browser runtimes"),
      header: (width) => [
        ...wrapTextWithAnsi(
          "plain HTTP stays first; enabled runtimes run in numbered order only when a page needs JavaScript",
          Math.max(1, width),
        ),
        "",
      ],
      body: this.runtimeSurface,
      footer: (width, context) => this.footerLines(width, context),
      placement: "full",
      minimumBodyRows: 3,
    });
  }

  private rows(): readonly BrowserRuntimeDefinition[] {
    const enabled = this.chain.map(browserRuntimeDefinition);
    const enabledIds = new Set(this.chain);
    return [...enabled, ...BROWSER_RUNTIMES.filter((runtime) => !enabledIds.has(runtime.id))];
  }

  private status(id: BrowserRuntimeId): BrowserRuntimeStatus {
    return this.runtimes.status(id, this.crawl4aiInstalled());
  }

  private selected(): BrowserRuntimeDefinition {
    return browserRuntimeDefinition(this.selectedId);
  }

  private createRuntimeList(activePane: ListDetailPane): ListDetail<BrowserRuntimeId> {
    const items = this.rows().map((runtime) => {
      const status = this.status(runtime.id);
      const priority = this.chain.indexOf(runtime.id);
      return {
        value: runtime.id,
        label: `${priority < 0 ? "[ ]" : `[${priority + 1}]`} ${runtime.label}`,
        description: this.fg(stateColor(status), stateLabel(status)),
      };
    });
    return new ListDetail({
      id: "browser-runtime",
      items,
      selectedValue: this.selectedId,
      activePane,
      breakpoint: 88,
      narrowMode: "stack",
      maxVisibleRows: 30,
      listEmptyState: "no browser runtimes are registered",
      listLegend: false,
      listTheme: createPickerTheme({
        fg: this.fg,
        bold: (text) => text,
      }),
      renderDetail: (selection, context) => this.runtimeDetail(selection, context.columns),
      onSelectionChange: (selection) => this.selectRuntime(selection),
      onSelect: (selection) => {
        this.selectRuntime(selection);
        this.beginAction();
      },
      onActivePaneChange: () => this.requestRender(),
      onCancel: () => {
        if (this.runtimeSurface?.activePane === "detail") {
          this.runtimeSurface.setActivePane("list");
          this.requestRender();
          return;
        }
        this.closeBoard();
      },
    });
  }

  private runtimeDetail(
    selection: ListDetailSelection<BrowserRuntimeId>,
    width: number,
  ): readonly string[] {
    const runtime = browserRuntimeDefinition(selection.value);
    return browserDetailLines({
      fg: this.fg,
      manager: this.runtimes,
      runtime,
      status: this.status(runtime.id),
      width,
    });
  }

  private selectRuntime(selection: ListDetailSelection<BrowserRuntimeId>): void {
    if (selection.value === this.selectedId) return;
    this.selectedId = selection.value;
    this.requestRender();
  }

  private refreshRuntimeList(): void {
    const activePane = this.runtimeSurface.activePane;
    this.runtimeSurface.replace(this.createRuntimeList(activePane));
  }

  private actionState(): BrowserBoardActionState {
    const status = this.status(this.selectedId);
    const enabledIndex = this.chain.indexOf(this.selectedId);
    return {
      enabledIndex,
      enabledCount: this.chain.length,
      ready: status.state === "ready",
      removable: status.definition.kind === "managed" && this.runtimes.canRemove(this.selectedId),
      selectedEnabled: enabledIndex >= 0,
      state: status.state,
    };
  }

  private browserActions(): readonly ActionBarAction<
    BrowserBoardAction,
    BrowserBoardActionState
  >[] {
    return [
      {
        id: "primary",
        value: "primary",
        keys: ["\u001b[13~"],
        keyHint: "enter",
        label: (state) => {
          if (state.state === "not-installed") return "install";
          if (!state.ready) return "inspect";
          return state.selectedEnabled ? "disable" : "enable";
        },
      },
      {
        id: "toggle",
        value: "toggle",
        keys: [" "],
        keyHint: "space",
        label: (state) => (state.selectedEnabled ? "disable" : "enable"),
      },
      {
        id: "earlier",
        value: "earlier",
        keys: ["\u001b[1;2A"],
        keyHint: "shift+up",
        label: "earlier",
        enabled: (state) => state.enabledIndex > 0,
      },
      {
        id: "later",
        value: "later",
        keys: ["\u001b[1;2B"],
        keyHint: "shift+down",
        label: "later",
        enabled: (state) => state.enabledIndex >= 0 && state.enabledIndex < state.enabledCount - 1,
      },
      {
        id: "remove",
        value: "remove",
        keys: ["r", "R"],
        keyHint: "r",
        label: "remove",
        enabled: (state) => state.removable,
      },
    ];
  }

  private invokeAction(
    invocation: ActionBarInvocation<BrowserBoardAction, BrowserBoardActionState>,
  ): void {
    switch (invocation.value) {
      case "primary":
        this.beginAction();
        break;
      case "toggle":
        this.toggle();
        break;
      case "earlier":
        this.reorder(-1);
        break;
      case "later":
        this.reorder(1);
        break;
      case "remove":
        this.beginRemove();
        break;
    }
    this.requestRender();
  }

  private persist(): void {
    const next = [...this.chain];
    this.ctx.updateScopedSettings("web", (current) => ({
      ...current,
      browserFallbacks: next,
    }));
  }

  private toggle(): void {
    const index = this.chain.indexOf(this.selectedId);
    if (index >= 0) {
      this.chain.splice(index, 1);
      this.persist();
      this.refreshRuntimeList();
      return;
    }
    const status = this.status(this.selectedId);
    if (status.state !== "ready") {
      this.unavailableNotice(status);
      return;
    }
    this.chain.push(this.selectedId);
    this.persist();
    this.refreshRuntimeList();
  }

  private reorder(delta: -1 | 1): void {
    const index = this.chain.indexOf(this.selectedId);
    const next = index + delta;
    if (index < 0 || next < 0 || next >= this.chain.length) return;
    const other = this.chain[next];
    if (other === undefined) return;
    this.chain[next] = this.selectedId;
    this.chain[index] = other;
    this.persist();
    this.refreshRuntimeList();
  }

  private unavailableNotice(status: BrowserRuntimeStatus): void {
    const label = status.definition.label;
    const message =
      status.state === "not-installed"
        ? `web: confirm the ${label} download with enter before enabling it`
        : status.state === "not-found"
          ? `web: ${label} was not found in standard locations or PATH`
          : status.state === "external-missing"
            ? `web: ${label} is user-managed; install it outside SyPi, then reopen browser runtimes`
            : `web: ${status.detail ?? `${label} is ${stateLabel(status)}`}`;
    this.ctx.ui.notify(message, status.state === "blocked" ? "error" : "warning");
  }

  private beginAction(): void {
    const status = this.status(this.selectedId);
    if (status.state === "not-installed") {
      this.mode = "confirm-install";
      this.confirmAction = 0;
      return;
    }
    if (status.state === "ready") {
      this.toggle();
      return;
    }
    this.unavailableNotice(status);
  }

  private beginRemove(): void {
    const status = this.status(this.selectedId);
    if (status.definition.kind !== "managed" || !this.runtimes.canRemove(this.selectedId)) return;
    this.mode = "confirm-remove";
    this.confirmAction = 1;
  }

  private async install(): Promise<void> {
    const id = this.selectedId;
    this.mode = "working";
    this.progress = undefined;
    this.controller = new AbortController();
    this.requestRender();
    try {
      const installed = await this.runtimes.install(id, this.controller.signal, (progress) => {
        this.progress = progress;
        this.requestRender();
      });
      const label = browserRuntimeDefinition(id).label;
      this.result = this.chain.includes(id)
        ? `web: installed ${label} ${installed.version}; it remains enabled`
        : `web: installed ${label} ${installed.version}; press space to enable it`;
      this.mode = "result";
    } catch (error) {
      this.result = error instanceof Error ? error.message : String(error);
      this.ctx.ui.notify(this.result, "warning");
      this.mode = "result";
    } finally {
      this.controller = undefined;
      this.refreshRuntimeList();
      this.requestRender();
    }
  }

  private async remove(): Promise<void> {
    const id = this.selectedId;
    this.mode = "working";
    this.progress = undefined;
    this.requestRender();
    try {
      const removed = await this.runtimes.remove(id);
      this.chain = this.chain.filter((entry) => entry !== id);
      this.persist();
      this.refreshRuntimeList();
      this.result = removed
        ? `web: removed ${browserRuntimeDefinition(id).label}`
        : `web: ${browserRuntimeDefinition(id).label} was already absent`;
      this.mode = "result";
    } catch (error) {
      this.result = error instanceof Error ? error.message : String(error);
      this.ctx.ui.notify(this.result, "warning");
      this.mode = "result";
    } finally {
      this.requestRender();
    }
  }

  handleInput(data: string): void {
    const keys = getKeybindings();
    if (this.mode === "working") {
      if (keys.matches(data, "tui.select.cancel")) this.controller?.abort();
      return;
    }
    if (this.mode === "result") {
      if (keys.matches(data, "tui.select.confirm") || keys.matches(data, "tui.select.cancel")) {
        this.mode = "browse";
        this.result = "";
        this.requestRender();
      }
      return;
    }
    if (this.mode === "confirm-install" || this.mode === "confirm-remove") {
      if (keys.matches(data, "tui.select.cancel")) {
        this.mode = "browse";
      } else if (keys.matches(data, "tui.select.up") || keys.matches(data, "tui.select.down")) {
        this.confirmAction = this.confirmAction === 0 ? 1 : 0;
      } else if (keys.matches(data, "tui.select.confirm")) {
        if (this.confirmAction === 1) this.mode = "browse";
        else if (this.mode === "confirm-install") void this.install();
        else void this.remove();
      }
      this.requestRender();
      return;
    }
    if (
      data === " " ||
      data === "r" ||
      data === "R" ||
      data === "\u001b[1;2A" ||
      data === "\u001b[1;2B"
    ) {
      this.actions.handleInput(data);
      this.requestRender();
      return;
    }
    this.runtimeSurface.handleInput(data);
    this.requestRender();
  }

  private footerPointer(intent: PointerIntent, width: number): void {
    if (intent.kind === "dismiss") {
      this.handleInput("\u001b");
    } else if (intent.kind === "scroll") {
      this.runtimeSurface.setActivePane("list");
      this.runtimeSurface.handleInput(intent.delta < 0 ? "\u001b[A" : "\u001b[B");
    } else if (this.mode === "confirm-install" || this.mode === "confirm-remove") {
      if (intent.kind === "hover" || intent.kind === "activate") {
        this.confirmAction = intent.column < width / 2 ? 0 : 1;
        if (intent.kind === "activate") this.handleInput("\r");
      }
    } else if (intent.kind === "activate" && this.mode === "result") {
      this.handleInput("\r");
    } else if (intent.kind === "activate" && this.mode === "working") {
      this.controller?.abort();
    } else if (intent.kind === "activate" && this.mode === "browse") {
      this.beginAction();
    }
    this.requestRender();
  }

  private actionLines(width: number): string[] {
    const runtime = this.selected();
    return browserActionLines({
      confirmAction: this.confirmAction,
      controllerActive: this.controller !== undefined,
      fg: this.fg,
      manager: this.runtimes,
      mode: this.mode,
      progress: this.progress,
      result: this.result,
      runtime,
      status: this.status(runtime.id),
      width,
    });
  }

  private footerLines(width: number, context?: RenderContext): string[] {
    const lines = this.mode === "browse" ? this.actions.render(width) : this.actionLines(width);
    context?.publish({
      id: "browser-runtime-actions",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, lines.length),
      handlePointer: (intent) => this.footerPointer(intent, width),
    });
    return this.mode === "browse" ? this.actions.render(width, context) : lines;
  }

  private renderContext(context: RenderContext | undefined): RenderContext | undefined {
    if (context === undefined) return undefined;
    const runtimes = this.rows();
    const regionId = (id: string): string => {
      if (id === "browser-runtime-detail") return "browser-runtime-details";
      const match = /^browser-runtime-item-(\d+)$/u.exec(id);
      const index = match?.[1] === undefined ? undefined : Number(match[1]);
      const runtime = index === undefined ? undefined : runtimes[index];
      return runtime === undefined ? id : `browser-runtime-${runtime.id}`;
    };
    const wrap = (target: RenderContext): RenderContext => ({
      publish: (region): void => target.publish({ ...region, id: regionId(region.id) }),
      offset: (rows, columns = 0): RenderContext => wrap(target.offset(rows, columns)),
      ...(target.setBounds === undefined
        ? {}
        : {
            setBounds: (bounds, anchor): void => target.setBounds?.(bounds, anchor),
          }),
    });
    return wrap(context);
  }

  render(width: number, context?: RenderContext): string[] {
    return this.shell.renderViewport(
      Math.max(1, width),
      this.viewportRows,
      this.renderContext(context),
    );
  }

  setViewportRows(rows: number): void {
    this.viewportRows = Math.max(8, Math.floor(rows));
  }

  invalidate(): void {
    this.shell.invalidate();
  }

  dispose(): void {
    this.controller?.abort();
    this.shell.dispose();
  }
}

export function registerBrowserSettings(
  api: ExtensionAPI,
  runtimes: BrowserRuntimeManager,
  crawl4aiInstalled: () => boolean,
): void {
  if (typeof api.registerSettingsRoute !== "function") return;
  const route: DirectSettingsRoute = {
    id: "extension-web-browser-runtimes",
    category: "tools",
    label: "browser runtimes",
    description: "download, detect, enable, and order key-free browser fallbacks",
    currentValue: () =>
      browserFallbackSummary(
        browserFallbacksFromSettings(api.readRegistrationScopedSettings("web")),
      ),
    content: (ctx, host) =>
      new BrowserRuntimeBoard({
        ctx,
        foreground: host.foreground,
        requestRender: () => host.requestRender(),
        close: () => host.close(),
        runtimes,
        crawl4aiInstalled,
      }),
    open: async (ctx) => {
      if (typeof ctx.ui.runBoard !== "function") {
        ctx.ui.notify("web: browser runtimes are available in Settings > tools", "info");
        return;
      }
      await ctx.ui.runBoard<void>({
        factory: (tui, theme, _keybindings, done) =>
          new BrowserRuntimeBoard({
            ctx,
            foreground: (color, text) => theme.fg(color, text),
            requestRender: () => tui.requestRender(),
            close: () => done(),
            runtimes,
            crawl4aiInstalled,
          }),
        frame: {
          title: "browser runtimes",
          size: "fullscreen",
          cancelValue: (): void => undefined,
        },
        dialog: async (): Promise<void> => undefined,
        headless: (): void => undefined,
      });
    },
  };
  api.registerSettingsRoute(route);
}
