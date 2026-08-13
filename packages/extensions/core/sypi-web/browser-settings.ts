import type {
  ExtensionAPI,
  ExtensionCommandContext,
  SettingsRouteRegistration,
  ThemeColor,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type CancelClaim,
  getKeybindings,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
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
  fitLines,
  formatBytes,
  installLocation,
  stateColor,
  stateLabel,
} from "./browser-settings-support.ts";

type Fg = (color: ThemeColor, text: string) => string;
type BoardMode = "browse" | "confirm-install" | "confirm-remove" | "working" | "result";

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
  private scrollTop = 0;
  private detailFocused = false;
  private detailScroll = 0;
  private detailMaxScroll = 0;

  readonly inputLayer = createInputLayer((data) => this.handleInput(data));
  readonly cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => this.mode !== "browse" || this.detailFocused,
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

  private selectedIndex(): number {
    return Math.max(
      0,
      this.rows().findIndex((runtime) => runtime.id === this.selectedId),
    );
  }

  private select(delta: -1 | 1): void {
    const rows = this.rows();
    if (rows.length === 0) return;
    const next = (this.selectedIndex() + delta + rows.length) % rows.length;
    this.selectedId = rows[next]?.id ?? this.selectedId;
    this.detailScroll = 0;
  }

  private scrollDetails(delta: -1 | 1): void {
    this.detailScroll = Math.max(0, Math.min(this.detailScroll + delta, this.detailMaxScroll));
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
      return;
    }
    const status = this.status(this.selectedId);
    if (status.state !== "ready") {
      this.unavailableNotice(status);
      return;
    }
    this.chain.push(this.selectedId);
    this.persist();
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
    if (data === "\t" || data === "\u001b[Z") {
      this.detailFocused = !this.detailFocused;
      this.requestRender();
      return;
    }
    if (this.detailFocused) {
      if (keys.matches(data, "tui.select.cancel")) {
        this.detailFocused = false;
        this.detailScroll = 0;
      } else if (keys.matches(data, "tui.select.up")) {
        this.scrollDetails(-1);
      } else if (keys.matches(data, "tui.select.down")) {
        this.scrollDetails(1);
      }
      this.requestRender();
      return;
    }
    if (keys.matches(data, "tui.select.cancel") || data === "q") {
      this.closeBoard();
      return;
    }
    if (data === " ") this.toggle();
    else if (data === "r" || data === "R") this.beginRemove();
    else if (data === "\u001b[1;2A") this.reorder(-1);
    else if (data === "\u001b[1;2B") this.reorder(1);
    else if (keys.matches(data, "tui.select.up")) this.select(-1);
    else if (keys.matches(data, "tui.select.down")) this.select(1);
    else if (keys.matches(data, "tui.select.confirm")) this.beginAction();
    this.requestRender();
  }

  private pointer(id: BrowserRuntimeId, intent: PointerIntent): void {
    if (this.mode !== "browse") {
      if (intent.kind === "dismiss") this.handleInput("\u001b");
      return;
    }
    if (intent.kind === "hover") {
      this.detailFocused = false;
      this.selectedId = id;
      this.detailScroll = 0;
    } else if (intent.kind === "activate") {
      this.detailFocused = false;
      this.selectedId = id;
      this.beginAction();
    } else if (intent.kind === "dismiss") {
      this.closeBoard();
    } else if (intent.kind === "scroll") {
      this.detailFocused = false;
      this.select(intent.delta);
    }
    this.requestRender();
  }

  private footerPointer(intent: PointerIntent, width: number): void {
    if (intent.kind === "dismiss") {
      this.handleInput("\u001b");
    } else if (intent.kind === "scroll") {
      this.select(intent.delta);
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

  private detailPointer(intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.handleInput("\u001b");
    } else if (intent.kind === "scroll") {
      this.detailFocused = true;
      this.scrollDetails(intent.delta);
    } else if (intent.kind === "hover" || intent.kind === "activate") {
      this.detailFocused = true;
    }
    this.requestRender();
  }

  private listLines(width: number, rows: number, context?: RenderContext): string[] {
    const entries = this.rows();
    if (entries.length === 0) return [this.fg("dim", "no browser runtimes are registered")];
    const selected = this.selectedIndex();
    if (selected < this.scrollTop) this.scrollTop = selected;
    if (selected >= this.scrollTop + rows) this.scrollTop = selected - rows + 1;
    this.scrollTop = Math.max(0, Math.min(this.scrollTop, Math.max(0, entries.length - rows)));
    const visible = entries.slice(this.scrollTop, this.scrollTop + rows);
    return visible.map((runtime, index) => {
      const status = this.status(runtime.id);
      const priority = this.chain.indexOf(runtime.id);
      const active = runtime.id === this.selectedId;
      const lead = `${active ? ">" : " "} ${priority < 0 ? "[ ]" : `[${priority + 1}]`} ${runtime.label}`;
      const state = stateLabel(status);
      const gap = Math.max(1, width - visibleWidth(lead) - visibleWidth(state));
      context?.publish({
        id: `browser-runtime-${runtime.id}`,
        column: 0,
        row: index,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => this.pointer(runtime.id, intent),
      });
      return truncateToWidth(
        `${this.fg(active ? "accent" : "text", lead)}${" ".repeat(gap)}${this.fg(stateColor(status), state)}`,
        width,
        "",
      );
    });
  }

  private detailLines(width: number): string[] {
    const runtime = this.selected();
    const status = this.status(runtime.id);
    const artifact = status.artifact;
    const facts = [
      this.fg("accent", runtime.label),
      runtime.summary,
      `status: ${stateLabel(status)}`,
      `source: ${runtime.kind}`,
      `engine: ${runtime.engine}`,
      `license: ${runtime.license}`,
      ...(runtime.version === undefined ? [] : [`version: ${runtime.version}`]),
      ...(status.executable === undefined ? [] : [`executable: ${status.executable}`]),
      ...(artifact === undefined ? [] : [`download: ${formatBytes(artifact.downloadBytes)}`]),
      ...(artifact?.installedBytes === undefined
        ? []
        : [`installed size: ${formatBytes(artifact.installedBytes)}`]),
      ...(runtime.kind === "managed"
        ? [`install location: ${installLocation(this.runtimes, runtime)}`]
        : []),
      ...(runtime.id === "chrome-headless-shell"
        ? ["install uses the system zip extractor; Linux system libraries are not bundled"]
        : []),
      ...(runtime.id === "lightpanda"
        ? [
            "experimental beta; incomplete Web API coverage",
            "SyPi sets LIGHTPANDA_DISABLE_TELEMETRY=true on every run",
          ]
        : []),
      ...(runtime.id === "crawl4ai"
        ? ["SyPi never downloads its Python package or Playwright browser"]
        : []),
      ...(status.detail === undefined ? [] : [status.detail]),
    ];
    return facts.flatMap((line) => wrapTextWithAnsi(line, Math.max(1, width)));
  }

  private actionLines(width: number): string[] {
    if (this.mode === "confirm-install" || this.mode === "confirm-remove") {
      const runtime = this.selected();
      const status = this.status(runtime.id);
      const verb = this.mode === "confirm-install" ? "download and install" : "remove";
      const warning =
        this.mode === "confirm-install"
          ? `${verb} ${runtime.label} ${runtime.version ?? ""}? License: ${runtime.license}. Download: ${status.artifact === undefined ? "unavailable" : formatBytes(status.artifact.downloadBytes)}. Install location: ${installLocation(this.runtimes, runtime)}. The fixed archive is SHA-256 verified before use.${runtime.experimental === true ? " Experimental runtime." : ""}`
          : `${verb} ${runtime.label} from ${installLocation(this.runtimes, runtime)}?`;
      const options = `${this.confirmAction === 0 ? ">" : " "} confirm    ${this.confirmAction === 1 ? ">" : " "} cancel`;
      return [
        ...wrapTextWithAnsi(this.fg("warning", warning), width),
        ...wrapTextWithAnsi(this.fg("accent", options), width),
        ...wrapTextWithAnsi(this.fg("dim", "up/down choose · enter confirm · esc cancel"), width),
      ];
    }
    if (this.mode === "working") {
      const progress = this.progress;
      if (progress === undefined) {
        return this.controller === undefined
          ? ["working..."]
          : ["working...", this.fg("dim", "esc cancel")];
      }
      const percent = Math.floor((progress.receivedBytes / progress.totalBytes) * 100);
      return [
        ...wrapTextWithAnsi(
          `${progress.stage}: ${Math.min(100, percent)}% (${formatBytes(progress.receivedBytes)} / ${formatBytes(progress.totalBytes)})`,
          width,
        ),
        this.fg("dim", "esc cancel"),
      ];
    }
    if (this.mode === "result") {
      return [...wrapTextWithAnsi(this.result, width), this.fg("dim", "enter/esc continue")];
    }
    return wrapTextWithAnsi(
      this.fg(
        "dim",
        "up/down move · enter action · space enable · shift+up/down order · r remove · tab details · esc back · click/wheel",
      ),
      width,
    );
  }

  render(width: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, width);
    const header = [
      this.fg("accent", "browser runtimes"),
      ...wrapTextWithAnsi(
        "plain HTTP stays first; enabled runtimes run in numbered order only when a page needs JavaScript",
        safeWidth,
      ),
      "",
    ];
    const footer = ["", ...this.actionLines(safeWidth)];
    const bodyRows = Math.max(3, this.viewportRows - header.length - footer.length);
    let body: string[];
    if (safeWidth >= 88) {
      const listWidth = Math.min(42, Math.max(32, Math.floor(safeWidth * 0.4)));
      const detailWidth = Math.max(1, safeWidth - listWidth - 3);
      const list = this.listLines(listWidth, bodyRows, context?.offset(header.length));
      const detailLines = this.detailLines(detailWidth);
      this.detailMaxScroll = Math.max(0, detailLines.length - bodyRows);
      this.detailScroll = Math.min(this.detailScroll, this.detailMaxScroll);
      const details = detailLines.slice(
        this.detailFocused ? this.detailScroll : 0,
        (this.detailFocused ? this.detailScroll : 0) + bodyRows,
      );
      body = Array.from({ length: bodyRows }, (_, index) => {
        const left = list[index] ?? "";
        const right = details[index] ?? "";
        return `${truncateToWidth(left, listWidth, "")}${" ".repeat(Math.max(0, listWidth - visibleWidth(left)))} ${this.fg("dim", "|")} ${truncateToWidth(right, detailWidth, "")}`;
      });
      context?.publish({
        id: "browser-runtime-details",
        column: listWidth + 3,
        row: header.length,
        width: detailWidth,
        height: bodyRows,
        handlePointer: (intent) => this.detailPointer(intent),
      });
    } else {
      const listRows = this.detailFocused
        ? 0
        : Math.max(2, Math.min(this.rows().length, Math.floor(bodyRows * 0.55)));
      const list =
        listRows === 0 ? [] : this.listLines(safeWidth, listRows, context?.offset(header.length));
      const detailBudget = this.detailFocused ? bodyRows : Math.max(0, bodyRows - list.length - 1);
      const detailLines = this.detailLines(safeWidth);
      this.detailMaxScroll = Math.max(0, detailLines.length - detailBudget);
      this.detailScroll = Math.min(this.detailScroll, this.detailMaxScroll);
      const details = detailLines.slice(
        this.detailFocused ? this.detailScroll : 0,
        (this.detailFocused ? this.detailScroll : 0) + detailBudget,
      );
      body = this.detailFocused
        ? fitLines(details, detailBudget)
        : [...list, this.fg("dim", "-".repeat(safeWidth)), ...fitLines(details, detailBudget)];
      if (detailBudget > 0) {
        context?.publish({
          id: "browser-runtime-details",
          column: 0,
          row: header.length + (this.detailFocused ? 0 : list.length + 1),
          width: safeWidth,
          height: detailBudget,
          handlePointer: (intent) => this.detailPointer(intent),
        });
      }
    }
    context?.publish({
      id: "browser-runtime-actions",
      column: 0,
      row: header.length + body.length,
      width: safeWidth,
      height: footer.length,
      handlePointer: (intent) => this.footerPointer(intent, safeWidth),
    });
    return [...header, ...body, ...footer];
  }

  setViewportRows(rows: number): void {
    this.viewportRows = Math.max(8, Math.floor(rows));
  }

  invalidate(): void {}

  dispose(): void {
    this.controller?.abort();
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
