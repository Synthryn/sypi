import {
  Container,
  getKeybindings,
  SettingsList,
  Spacer,
  Text,
  truncateToWidth,
  visibleWidth,
  type RenderContext,
  type SettingsListTheme,
  type SettingItem,
} from "@synthryn/sypi-tui";
import { getSettingsListTheme, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

/** A runtime model fact suitable for Settings presentation. */
export interface SettingsModelFact {
  readonly provider: string;
  readonly id: string;
  readonly label: string;
  readonly contextWindow?: number;
  readonly cost?: {
    readonly input: number;
    readonly output: number;
  };
  readonly reasoning?: boolean;
  readonly input?: readonly ("text" | "image")[];
}

export interface SettingsModelsRefresh {
  readonly models: readonly SettingsModelFact[];
  readonly error?: string;
}

/** Provider state shown above the model catalog in the settings browser. */
export interface SettingsProviderFact {
  readonly id: string;
  readonly label: string;
  readonly configured: boolean;
  readonly auth: string;
  readonly modelCount: number;
  readonly loginAvailable: boolean;
}

/** Narrow runtime seam: Settings can render cached facts without owning catalog state. */
export interface SettingsModelsSource {
  snapshot(): readonly SettingsModelFact[];
  refresh(options: { readonly signal: AbortSignal }): Promise<SettingsModelsRefresh>;
}

export interface SettingsModelsOptions {
  readonly source: SettingsModelsSource;
  readonly active?: { readonly provider: string; readonly id: string };
  readonly providers?: readonly SettingsProviderFact[];
  readonly loginProvider?: (providerId: string) => void;
  select(model: SettingsModelFact): Promise<void>;
  close(): void;
}

type ModelScope = string;
type PaneFocus = "providers" | "models";

// Settings passes the content pane, not the full terminal width; 88 keeps a
// 30-cell provider column and a useful model column inside a 120-cell board.
const MODELS_SPLIT_MIN_COLUMNS = 88;

function modelKey(model: Pick<SettingsModelFact, "provider" | "id">): string {
  return `${model.provider}/${model.id}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatContextWindow(tokens: number | undefined): string | undefined {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return undefined;
  if (tokens >= 1_000_000)
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}m context`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k context`;
  return `${Math.round(tokens)} context`;
}

function formatCost(cost: SettingsModelFact["cost"]): string | undefined {
  if (cost === undefined || !Number.isFinite(cost.input) || !Number.isFinite(cost.output)) {
    return undefined;
  }
  if (cost.input === 0 && cost.output === 0) return "free";
  return `$${cost.input}/$${cost.output} per 1m`;
}

function modelCapabilities(model: SettingsModelFact): string {
  const capabilities = [
    ...(model.reasoning === true ? ["reasoning"] : []),
    ...(model.input?.includes("image") === true ? ["vision"] : []),
  ];
  return capabilities.length === 0 ? "text" : capabilities.join(" · ");
}

function modelDescription(model: SettingsModelFact): string {
  const details = [
    model.label,
    `${model.provider}/${model.id}`,
    modelCapabilities(model),
    formatContextWindow(model.contextWindow),
    formatCost(model.cost),
  ].filter((value): value is string => value !== undefined);
  return details.join(" · ");
}

function modelRowValue(model: SettingsModelFact, activeKey: string | undefined): string {
  const context = formatContextWindow(model.contextWindow)?.replace(/ context$/, " ctx");
  const cost = formatCost(model.cost)?.replace(/ per 1m$/, "/M");
  return [
    modelKey(model) === activeKey ? "current" : "select",
    modelCapabilities(model),
    context,
    cost,
  ]
    .filter((value): value is string => value !== undefined)
    .join(" · ");
}

function providerRowLabel(provider: SettingsProviderFact, modelCount: number): string {
  return `${provider.label} · ${modelCount} model${modelCount === 1 ? "" : "s"}`;
}

function providerRowValue(provider: SettingsProviderFact): string {
  return provider.configured ? "connected" : provider.loginAvailable ? "sign in" : "not configured";
}

function sortModels(
  models: readonly SettingsModelFact[],
  activeKey: string | undefined,
): SettingsModelFact[] {
  return [...models].toSorted((left, right) => {
    const leftActive = modelKey(left) === activeKey;
    const rightActive = modelKey(right) === activeKey;
    if (leftActive !== rightActive) return leftActive ? -1 : 1;
    const provider = left.provider.localeCompare(right.provider);
    if (provider !== 0) return provider;
    const label = left.label.localeCompare(right.label);
    return label !== 0 ? label : left.id.localeCompare(right.id);
  });
}

function padPane(line: string, width: number): string {
  const truncated = truncateToWidth(line, width, "");
  return `${truncated}${" ".repeat(Math.max(0, width - visibleWidth(truncated)))}`;
}

/**
 * Settings-local model browser. It starts from a cached snapshot; network work
 * happens only after an explicit refresh, and cancellation never blocks input.
 */
export class SettingsModelsComponent extends Container {
  readonly #source: SettingsModelsSource;
  readonly #select: (model: SettingsModelFact) => Promise<void>;
  readonly #close: () => void;
  readonly #providers: readonly SettingsProviderFact[];
  readonly #loginProvider: ((providerId: string) => void) | undefined;
  #models: readonly SettingsModelFact[];
  #active: { readonly provider: string; readonly id: string } | undefined;
  #list: SettingsList | undefined;
  #refreshAbort: AbortController | undefined;
  #closed = false;
  #status: string;
  #scope: ModelScope | undefined;
  #providerList: SettingsList | undefined;
  #modelList: SettingsList | undefined;
  #wide = false;
  #wideFocus: PaneFocus = "providers";
  #viewportRows: number | undefined;

  constructor(options: SettingsModelsOptions) {
    super();
    this.#source = options.source;
    this.#select = (model) => options.select(model);
    this.#close = () => options.close();
    this.#providers = options.providers ?? [];
    this.#loginProvider = options.loginProvider;
    this.#active = options.active;
    this.#models = options.source.snapshot();
    this.#status =
      this.#models.length === 0
        ? "no cached models; run /login for a provider or refresh to check configured providers"
        : "cached model facts";
    this.rebuild();
  }

  handleInput(data: string): void {
    if (this.#wide) {
      const keybindings = getKeybindings();
      if (this.#scope !== undefined && keybindings.matches(data, "tui.select.cancel")) {
        this.#refreshAbort?.abort();
        this.#refreshAbort = undefined;
        this.#scope = undefined;
        this.#wideFocus = "providers";
        this.rebuild();
        return;
      }
      if (keybindings.matches(data, "tui.input.tab") || data === "\u001b[Z") {
        this.#wideFocus = this.#wideFocus === "providers" ? "models" : "providers";
        return;
      }
      if (keybindings.matches(data, "tui.editor.cursorRight")) {
        this.#wideFocus = "models";
        return;
      }
      if (keybindings.matches(data, "tui.editor.cursorLeft")) {
        this.#wideFocus = "providers";
        return;
      }
      (this.#wideFocus === "providers" ? this.#providerList : this.#modelList)?.handleInput(data);
      return;
    }
    if (this.#scope !== undefined && getKeybindings().matches(data, "tui.select.cancel")) {
      this.#refreshAbort?.abort();
      this.#refreshAbort = undefined;
      this.#scope = undefined;
      this.rebuild();
      return;
    }
    this.#list?.handleInput(data);
  }

  override render(width: number, context?: RenderContext): string[] {
    this.#wide = width >= MODELS_SPLIT_MIN_COLUMNS;
    const lines = this.#wide ? this.renderWide(width, context) : super.render(width, context);
    return this.fitViewport(lines);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    this.#viewportRows = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 1;
    const budget = this.listRowBudget();
    this.#list?.setMaxVisible(budget);
    this.#providerList?.setMaxVisible(budget);
    this.#modelList?.setMaxVisible(budget);
    return this.render(width, context);
  }

  dispose(): void {
    this.#closed = true;
    this.#refreshAbort?.abort();
    this.#refreshAbort = undefined;
  }

  private rebuild(): void {
    const narrowSelection = this.#list?.selectedItemId();
    const providerSelection = this.#providerList?.selectedItemId();
    const modelSelection = this.#modelList?.selectedItemId();
    this.clear();
    this.addChild(new DynamicBorder());
    const activeKey = this.#active === undefined ? undefined : modelKey(this.#active);
    const models = sortModels(this.#models, activeKey);
    const modelCounts = new Map<string, number>();
    for (const model of models) {
      modelCounts.set(model.provider, (modelCounts.get(model.provider) ?? 0) + 1);
    }
    const providerFacts = this.providerFacts(models, modelCounts);
    const providerIds = providerFacts.map((provider) => provider.id);
    const connectedCount = providerFacts.filter((provider) => provider.configured).length;
    const modelCount = models.length;
    const activeModel = models.find((model) => modelKey(model) === activeKey);
    const scopedModels =
      this.#scope === undefined || this.#scope === "all"
        ? models
        : models.filter((model) => model.provider === this.#scope);
    const scopedProvider = providerFacts.find((provider) => provider.id === this.#scope);
    const catalogStatus =
      modelCount === 0
        ? "no models discovered; run /login for a provider, then refresh"
        : `${modelCount} model${modelCount === 1 ? "" : "s"} · ${providerIds.length} provider${providerIds.length === 1 ? "" : "s"} · ${connectedCount} connected`;
    this.addChild(
      new Text(
        theme.bold(
          theme.fg(
            "accent",
            this.#scope === undefined
              ? "models & providers"
              : this.#scope === "all"
                ? "models · all providers"
                : `models · ${scopedProvider?.label ?? this.#scope}`,
          ),
        ),
        0,
        0,
      ),
    );
    this.addChild(new Text(theme.bold(theme.fg("text", "current model")), 0, 0));
    this.addChild(new Text(theme.fg("accent", activeKey ?? "not selected"), 0, 0));
    this.addChild(
      new Text(
        theme.fg(
          "muted",
          activeModel === undefined
            ? "select a model below to use it for the next turn"
            : `${modelDescription(activeModel)} · next turn`,
        ),
        0,
        0,
      ),
    );
    this.addChild(new Spacer(1));
    const refreshItem: SettingItem = {
      id: "refresh",
      label: "refresh catalog",
      description: `${this.#status}; ${catalogStatus}`,
      currentValue: this.#refreshAbort === undefined ? "ready" : "refreshing",
      values: ["refresh"],
    };
    const allScopeItem: SettingItem = {
      id: "scope:all",
      label: "all providers",
      description: `${modelCount} model${modelCount === 1 ? "" : "s"} across ${providerIds.length} provider${providerIds.length === 1 ? "" : "s"}`,
      currentValue: this.#scope === undefined || this.#scope === "all" ? "focused" : "browse",
      searchTerms: "all models catalog providers",
      values: ["open"],
    };
    const providerItems: SettingItem[] = providerFacts.map((provider) => {
      const count = modelCounts.get(provider.id) ?? provider.modelCount;
      return {
        id: `provider:${provider.id}`,
        label: providerRowLabel(provider, count),
        description: provider.auth,
        currentValue: this.#scope === provider.id ? "focused" : providerRowValue(provider),
        searchTerms: `${provider.id} ${provider.label} ${provider.auth} ${provider.configured ? "connected" : "sign in"}`,
        values: ["open"],
      };
    });
    const modelItems: SettingItem[] = scopedModels.map((model) => ({
      id: `model:${modelKey(model)}`,
      label: model.label,
      description: `${modelDescription(model)} · select as the current session model`,
      searchTerms: `${model.provider} ${model.id} ${model.label}`,
      currentValue: modelRowValue(model, activeKey),
      values: ["select"],
    }));
    if (scopedModels.length === 0) {
      modelItems.push({
        id: "scope:empty",
        label: "no models available",
        description: "refresh after signing in or check the provider credentials",
        currentValue: "empty",
        values: ["empty"],
      });
    }
    const items: SettingItem[] = [refreshItem];
    if (this.#scope === undefined) {
      items.push(allScopeItem, ...providerItems);
    } else {
      items.push({
        id: "scope:back",
        label: "all providers",
        description: "back to provider scopes",
        currentValue: "back",
        values: ["back"],
      });
      items.push(...modelItems);
    }
    this.#list = new SettingsList(
      items,
      this.listRowBudget(),
      getSettingsListTheme(),
      (id) => this.activate(id),
      () => this.cancel(),
      { enableSearch: true, initialItemId: narrowSelection },
    );
    const preferredProvider =
      this.#scope === undefined || this.#scope === "all" ? "scope:all" : `provider:${this.#scope}`;
    this.#providerList = new SettingsList(
      [refreshItem, allScopeItem, ...providerItems],
      this.listRowBudget(),
      this.paneTheme("providers"),
      (id) => this.activate(id),
      () => this.cancel(),
      {
        enableSearch: true,
        showHint: false,
        initialItemId: providerSelection ?? preferredProvider,
      },
    );
    this.#modelList = new SettingsList(
      modelItems,
      this.listRowBudget(),
      this.paneTheme("models"),
      (id) => this.activate(id),
      () => this.cancel(),
      {
        enableSearch: true,
        showHint: false,
        initialItemId:
          modelSelection ?? (activeKey === undefined ? undefined : `model:${activeKey}`),
      },
    );
    this.addChild(this.#list);
    this.addChild(new DynamicBorder());
  }

  private providerFacts(
    models: readonly SettingsModelFact[],
    modelCounts: ReadonlyMap<string, number>,
  ): SettingsProviderFact[] {
    const facts = new Map<string, SettingsProviderFact>();
    for (const provider of this.#providers) {
      facts.set(provider.id, {
        ...provider,
        modelCount: modelCounts.get(provider.id) ?? provider.modelCount,
      });
    }
    for (const model of models) {
      if (facts.has(model.provider)) continue;
      facts.set(model.provider, {
        id: model.provider,
        label: model.provider,
        configured: false,
        auth: "catalog",
        modelCount: modelCounts.get(model.provider) ?? 0,
        loginAvailable: false,
      });
    }
    return [...facts.values()].toSorted((left, right) => left.label.localeCompare(right.label));
  }

  private paneTheme(focus: PaneFocus): SettingsListTheme {
    const base = getSettingsListTheme();
    const isFocused = (): boolean => this.#wideFocus === focus;
    return {
      label: (text, selected) =>
        isFocused() ? base.label(text, selected) : theme.fg("muted", text),
      value: (text, selected) => (isFocused() ? base.value(text, selected) : theme.fg("dim", text)),
      description: (text) => (isFocused() ? base.description(text) : theme.fg("dim", text)),
      cursor: isFocused() ? base.cursor : "  ",
      hint: base.hint,
    };
  }

  private renderWide(width: number, context?: RenderContext): string[] {
    const providerList = this.#providerList;
    const modelList = this.#modelList;
    if (providerList === undefined || modelList === undefined) return super.render(width, context);

    const separatorWidth = 3;
    const leftWidth = Math.min(48, Math.max(30, Math.floor((width - separatorWidth) * 0.34)));
    const rightWidth = Math.max(1, width - separatorWidth - leftWidth);
    const activeKey = this.#active === undefined ? undefined : modelKey(this.#active);
    const border = new DynamicBorder().render(width)[0] ?? "";
    const scopeLabel =
      this.#scope === undefined || this.#scope === "all" ? "all providers" : this.#scope;
    const header = [
      border,
      theme.bold(theme.fg("accent", "models & providers")),
      theme.fg(
        "muted",
        `${this.#models.length} model${this.#models.length === 1 ? "" : "s"} · ${scopeLabel}`,
      ),
      theme.fg("muted", `current model · ${activeKey ?? "not selected"}`),
      theme.fg("dim", truncateToWidth(this.#status, width, "")),
    ];
    const leftTitle =
      this.#wideFocus === "providers"
        ? theme.bold(theme.fg("accent", "providers & scopes · focused"))
        : theme.fg("muted", "providers & scopes");
    const rightTitle =
      this.#wideFocus === "models"
        ? theme.bold(theme.fg("accent", `models · ${scopeLabel} · focused`))
        : theme.fg("muted", `models · ${scopeLabel}`);
    const paneTitle = `${padPane(leftTitle, leftWidth)}${theme.fg("borderAccent", "│")}  ${padPane(rightTitle, rightWidth)}`;
    const listRow = header.length + 2;
    const leftLines = providerList.render(
      leftWidth,
      context === undefined
        ? undefined
        : this.focusContext(context.offset(listRow, 0), "providers"),
    );
    const rightLines = modelList.render(
      rightWidth,
      context === undefined
        ? undefined
        : this.focusContext(context.offset(listRow, leftWidth + separatorWidth), "models"),
    );
    const bodyRows = Math.max(leftLines.length, rightLines.length);
    const body: string[] = [];
    for (let index = 0; index < bodyRows; index += 1) {
      body.push(
        `${padPane(leftLines[index] ?? "", leftWidth)}${theme.fg("borderAccent", "│")}  ${padPane(rightLines[index] ?? "", rightWidth)}`,
      );
    }
    const focusHint =
      this.#wideFocus === "providers"
        ? "tab/right/click focus models"
        : "shift+tab/left/click focus providers";
    const footer = theme.fg(
      "dim",
      truncateToWidth(
        `  ${focusHint} · enter/click choose · esc ${this.#scope === undefined ? "close" : "all providers"} · type search`,
        width,
        "",
      ),
    );
    return [border, ...header.slice(1), paneTitle, ...body, "", footer, border];
  }

  private focusContext(context: RenderContext, focus: PaneFocus): RenderContext {
    return {
      publish: (region) =>
        context.publish({
          ...region,
          handlePointer: (intent) => {
            this.#wideFocus = focus;
            region.handlePointer(intent);
          },
        }),
      offset: (rows, columns = 0) => this.focusContext(context.offset(rows, columns), focus),
    };
  }

  private activate(id: string): void {
    if (id === "refresh") {
      void this.refresh();
      return;
    }
    if (id === "scope:all") {
      this.#scope = "all";
      this.rebuild();
      return;
    }
    if (id === "scope:back") {
      this.#scope = undefined;
      this.rebuild();
      return;
    }
    if (id.startsWith("provider:")) {
      const providerId = id.slice("provider:".length);
      const provider = this.#providers.find((candidate) => candidate.id === providerId);
      if (
        provider !== undefined &&
        !provider.configured &&
        provider.loginAvailable &&
        this.#loginProvider !== undefined
      ) {
        this.#loginProvider(provider.id);
        this.#close();
        return;
      }
      this.#scope = providerId;
      this.rebuild();
      return;
    }
    if (!id.startsWith("model:")) return;
    const selected = this.#models.find((model) => `model:${modelKey(model)}` === id);
    if (selected !== undefined) void this.selectModel(selected);
  }

  private listRowBudget(): number {
    const rows = this.#viewportRows ?? process.stdout.rows;
    if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) return 10;
    return Math.max(3, Math.floor(rows) - 16);
  }

  private fitViewport(lines: string[]): string[] {
    const rows = this.#viewportRows;
    if (rows === undefined || lines.length === rows) return lines;
    if (rows === 1) return [lines[0] ?? ""];
    const bottom = lines.at(-1) ?? "";
    if (lines.length > rows) return [...lines.slice(0, rows - 1), bottom];
    return [
      ...lines.slice(0, -1),
      ...Array.from({ length: rows - lines.length }, () => ""),
      bottom,
    ];
  }

  private async refresh(): Promise<void> {
    if (this.#refreshAbort !== undefined) return;
    const abort = new AbortController();
    this.#refreshAbort = abort;
    this.#status = "refreshing configured provider catalogs";
    this.rebuild();
    try {
      const result = await this.#source.refresh({ signal: abort.signal });
      if (this.#closed || this.#refreshAbort !== abort) return;
      this.#models = result.models;
      this.#status =
        result.error === undefined
          ? "catalog refreshed"
          : `refresh failed: ${result.error}; cached models retained`;
    } catch (error) {
      if (this.#closed || this.#refreshAbort !== abort) return;
      this.#status = abort.signal.aborted
        ? "refresh cancelled; cached models retained"
        : `refresh failed: ${errorMessage(error)}; cached models retained`;
    } finally {
      if (this.#refreshAbort === abort) {
        this.#refreshAbort = undefined;
        if (!this.#closed) this.rebuild();
      }
    }
  }

  private async selectModel(model: SettingsModelFact): Promise<void> {
    this.#status = `selecting ${model.label}`;
    this.rebuild();
    try {
      await this.#select(model);
      if (this.#closed) return;
      this.#active = { provider: model.provider, id: model.id };
      this.#status = `selected ${model.label}`;
    } catch (error) {
      if (this.#closed) return;
      this.#status = `model selection failed: ${errorMessage(error)}`;
    }
    if (!this.#closed) this.rebuild();
  }

  private cancel(): void {
    this.dispose();
    this.#close();
  }
}
