import {
  type Component,
  Container,
  type Focusable,
  fuzzyFilter,
  type PointerIntent,
  type RenderContext,
  Spacer,
  Text,
  type TUI,
} from "@synthryn/sypi-tui";
import type { ExtensionCommandContext } from "../../core/extensions/types.ts";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { AsyncStateView } from "../../core/tui/async-state.ts";
import { ConfirmDialog, type ConfirmDialogResult } from "../../core/tui/confirm-dialog.ts";
import { composeComponent } from "../../core/tui/interaction.ts";
import { legend } from "../../core/tui/legend.ts";
import {
  ABORT_BINDING,
  COMMIT_BINDING,
  CURSOR_BINDING,
  DISMISS_BINDING,
  type Binding,
} from "../../core/tui/list-surface-event.ts";
import { modalComponent } from "../../core/tui/modal.ts";
import { modalOverlayOptions } from "../../core/tui/overlay.ts";
import { Picker, type PickerItem } from "../../core/tui/picker.ts";
import { SearchablePicker } from "../../core/tui/searchable-picker.ts";
import { TextPrompt } from "../../core/tui/text-prompt.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { LlamaModelInfo, LlamaProgress } from "./client.ts";
import type { HuggingFaceModel } from "./huggingface.ts";

export type LlamaManagerAction =
  | { type: "model"; model: LlamaModelInfo }
  | { type: "download" }
  | { type: "close" };

interface ProgressState extends LlamaProgress {
  title: string;
  model: string;
}

function contextLabel(model: LlamaModelInfo): string | undefined {
  const context = model.meta?.n_ctx ?? model.meta?.n_ctx_train;
  if (context) return context >= 1000 ? `${Math.round(context / 1000)}k` : String(context);
  const args = model.status.args ?? [];
  for (let index = 0; index < args.length - 1; index++) {
    if (args[index] !== "--ctx-size" && args[index] !== "-c" && args[index] !== "-ctx") continue;
    const value = Number(args[index + 1]);
    if (Number.isFinite(value) && value > 0)
      return value >= 1000 ? `${Math.round(value / 1000)}k` : String(value);
  }
  return undefined;
}

function modelDescription(model: LlamaModelInfo): string {
  const details: string[] = [];
  const loaded = model.status.value === "loaded" || model.status.value === "sleeping";
  if (loaded) details.push("loaded");
  else if (model.status.value !== "unloaded") details.push(model.status.value);
  const context = loaded ? contextLabel(model) : undefined;
  if (context) details.push(`${context} context`);
  return details.join(" · ");
}

function selectTheme(theme: Theme) {
  return {
    selectedPrefix: (text: string) => theme.fg("accent", text),
    selectedText: (text: string) => theme.fg("accent", text),
    description: (text: string) => theme.fg("muted", text),
    scrollInfo: (text: string) => theme.fg("dim", text),
    noMatch: (text: string) => theme.fg("muted", text),
  };
}

function bindingAction(binding: Binding, action: string): Binding {
  return { ...binding, action };
}

function pickerLegend(theme: Theme, action: string, dismiss: string) {
  return legend({
    bindings: [
      CURSOR_BINDING,
      bindingAction(COMMIT_BINDING, action),
      bindingAction(DISMISS_BINDING, dismiss),
    ],
    style: (text) => theme.fg("dim", text),
  });
}

function searchLegend(theme: Theme) {
  const typeBinding: Binding = {
    kind: "text",
    capability: "type",
    keys: [["text", 0]],
    keyHint: "type",
    pointers: [],
    pointerHint: "",
    action: "search",
  };
  return legend({
    bindings: [
      typeBinding,
      CURSOR_BINDING,
      bindingAction(COMMIT_BINDING, "select"),
      bindingAction(DISMISS_BINDING, "back"),
    ],
    style: (text) => theme.fg("dim", text),
  });
}

function progressLegend(theme: Theme) {
  return legend({
    bindings: [ABORT_BINDING],
    style: (text) => theme.fg("dim", text),
  });
}

function splitTitle(value: string): {
  readonly title: string;
  readonly details: readonly string[];
} {
  const [first = "", ...details] = value.split(/\r?\n/gu);
  return { title: first.trim() || "llama.cpp", details };
}

function modalBody(
  theme: Theme,
  details: readonly string[],
  body: readonly Component[],
): Container {
  const container = new Container();
  for (const detail of details) {
    if (detail === "") container.addChild(new Spacer(1));
    else container.addChild(new Text(theme.fg("muted", detail), 1, 0));
  }
  if (details.length > 0 && body.length > 0) container.addChild(new Spacer(1));
  for (const child of body) container.addChild(child);
  return container;
}

function remapContext(
  context: RenderContext,
  ids: Readonly<Record<string, string>>,
): RenderContext {
  return {
    publish(region): void {
      context.publish({ ...region, id: ids[region.id] ?? region.id });
    },
    offset(rows, columns = 0): RenderContext {
      return remapContext(context.offset(rows, columns), ids);
    },
  };
}

function preserveConfirmPointerIds(dialog: ConfirmDialog<boolean>): Component {
  const ids = {
    "confirm-dialog-action-confirm": "select-item-0",
    "confirm-dialog-action-cancel": "select-item-1",
  } as const;
  return {
    render: (width, context) => dialog.render(width, context && remapContext(context, ids)),
    renderViewport: (width, rows, context) =>
      dialog.renderViewport(width, rows, context && remapContext(context, ids)),
    invalidate: () => dialog.invalidate(),
    dispose: () => dialog.dispose(),
  };
}

export interface LlamaUi {
  showModels(serverUrl: string, models: LlamaModelInfo[]): Promise<LlamaManagerAction>;
  select(title: string, options: string[]): Promise<string | undefined>;
  confirm(title: string, message: string): Promise<boolean>;
  connectionError(serverUrl: string, message: string): Promise<"retry" | "close">;
  searchModels(
    search: (query: string, signal: AbortSignal) => Promise<HuggingFaceModel[]>,
  ): Promise<string | undefined>;
  showStatus(title: string, message: string): void;
  progress(state: ProgressState): Promise<void>;
  updateProgress(state: ProgressState): void;
}

function compactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(value);
}

class HuggingFaceResultRow implements Component {
  private readonly text: Text;
  private readonly id: string;
  private readonly index: number;
  private readonly onPointer: (index: number, intent: PointerIntent) => void;

  constructor(
    index: number,
    modelId: string,
    line: string,
    onPointer: (index: number, intent: PointerIntent) => void,
  ) {
    this.index = index;
    this.onPointer = onPointer;
    this.id = `llama-search:${modelId}`;
    this.text = new Text(line, 0, 0);
  }

  invalidate(): void {
    this.text.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    const lines = this.text.render(width);
    context?.publish({
      id: this.id,
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, lines.length),
      activateOnRelease: true,
      handlePointer: (intent) => this.onPointer(this.index, intent),
    });
    return lines;
  }
}

class HuggingFaceSearch extends Container implements Focusable {
  readonly pointerPolicy = "full" as const;
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager;
  private readonly search: (query: string, signal: AbortSignal) => Promise<HuggingFaceModel[]>;
  private readonly cache: Map<string, HuggingFaceModel[]>;
  private readonly onSelectModel: (model: string | undefined) => void;
  private readonly prompt: TextPrompt;
  private readonly resultsContainer = new Container();
  private results: HuggingFaceModel[] = [];
  private filteredResults: HuggingFaceModel[] = [];
  private selectedIndex = 0;
  private query = "";
  private status = "Type at least 2 characters";
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private request: AbortController | undefined;
  private closed = false;
  private isFocused = false;

  constructor(
    tui: TUI,
    theme: Theme,
    keybindings: KeybindingsManager,
    search: (query: string, signal: AbortSignal) => Promise<HuggingFaceModel[]>,
    cache: Map<string, HuggingFaceModel[]>,
    onSelectModel: (model: string | undefined) => void,
  ) {
    super();
    this.tui = tui;
    this.theme = theme;
    this.keybindings = keybindings;
    this.search = search;
    this.cache = cache;
    this.onSelectModel = onSelectModel;
    this.addChild(new Text(theme.fg("dim", "Model name or owner/repository[:quant]"), 1, 0));
    this.prompt = new TextPrompt({
      theme,
      submitLabel: "select",
      cancelLabel: "back",
      regionIdPrefix: "llama-search",
      requestRender: () => this.tui.requestRender(),
      onSubmit: (value) => this.submitQuery(value),
      onCancel: () => this.close(undefined),
      onChange: (value) => {
        const query = value.trim();
        if (query === this.query) return;
        this.query = query;
        this.scheduleSearch();
      },
    });
    this.addChild(
      composeComponent(this.prompt, {
        childOwnership: "owned",
        render: (prompt, width, context) => prompt.renderViewport(width, 1, context),
      }),
    );
    this.addChild(new Spacer(1));
    this.addChild(this.resultsContainer);
    this.updateResults();
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(value: boolean) {
    this.isFocused = value;
    this.prompt.focused = value;
  }

  private submitQuery(value: string): void {
    const query = value.trim();
    const exact = /^[^/\s]+\/[^:\s]+(?::[^\s:]+)?$/u.test(query) ? query : undefined;
    const selected = exact ?? this.filteredResults[this.selectedIndex]?.id;
    if (selected) this.close(selected);
  }

  private updateResults(): void {
    this.resultsContainer.clear();
    const maxVisible = 10;
    const start = Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(maxVisible / 2),
        this.filteredResults.length - maxVisible,
      ),
    );
    const end = Math.min(start + maxVisible, this.filteredResults.length);
    for (let index = start; index < end; index++) {
      const model = this.filteredResults[index];
      if (!model) continue;
      const prefix = index === this.selectedIndex ? "→ " : "  ";
      const details = `${compactCount(model.downloads)} downloads`;
      this.resultsContainer.addChild(
        new HuggingFaceResultRow(
          index,
          model.id,
          index === this.selectedIndex
            ? this.theme.fg("accent", `${prefix}${model.id}  ${details}`)
            : `${prefix}${model.id}${this.theme.fg("muted", `  ${details}`)}`,
          (rowIndex, intent) => this.handleResultPointer(rowIndex, intent),
        ),
      );
    }
    if (start > 0 || end < this.filteredResults.length) {
      this.resultsContainer.addChild(
        new Text(
          this.theme.fg("dim", `  (${this.selectedIndex + 1}/${this.filteredResults.length})`),
          0,
          0,
        ),
      );
    }
    if (this.filteredResults.length === 0) {
      this.resultsContainer.addChild(new Text(this.theme.fg("dim", `  ${this.status}`), 0, 0));
    } else if (this.status === "Searching Hugging Face…") {
      this.resultsContainer.addChild(new Text(this.theme.fg("dim", `  ${this.status}`), 0, 0));
    }
    this.tui.requestRender();
  }

  private filterResults(): void {
    if (this.query) {
      const matches = new Set(
        fuzzyFilter(this.results, this.query, (model) => model.id).map((model) => model.id),
      );
      this.filteredResults = this.results.filter((model) => matches.has(model.id));
    } else {
      this.filteredResults = this.results;
    }
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.filteredResults.length - 1));
    this.updateResults();
  }

  private scheduleSearch(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.request?.abort();
    this.request = undefined;
    if (this.query.length < 2) {
      this.status = "Type at least 2 characters";
      this.filterResults();
      return;
    }
    const cached = this.cache.get(this.query.toLowerCase());
    if (cached) {
      this.results = cached;
      this.status = cached.length === 0 ? "No GGUF models found" : "";
      this.filterResults();
      return;
    }
    this.status = "Searching Hugging Face…";
    this.filterResults();
    this.debounce = setTimeout(() => void this.runSearch(this.query), 500);
  }

  private async runSearch(query: string): Promise<void> {
    const request = new AbortController();
    this.request = request;
    try {
      const results = await this.search(query, request.signal);
      this.cache.set(query.toLowerCase(), results);
      if (this.closed || request.signal.aborted || this.query !== query) return;
      this.results = results;
      this.selectedIndex = 0;
      this.status = results.length === 0 ? "No GGUF models found" : "";
      this.filterResults();
    } catch (error) {
      if (this.closed || request.signal.aborted || this.query !== query) return;
      this.results = [];
      this.status = error instanceof Error ? error.message : String(error);
      this.filterResults();
    } finally {
      if (this.request === request) this.request = undefined;
    }
  }

  private close(model: string | undefined): void {
    if (this.closed) return;
    this.closed = true;
    if (this.debounce) clearTimeout(this.debounce);
    this.request?.abort();
    this.onSelectModel(model);
  }

  handleInput(data: string): void {
    if (this.keybindings.matches(data, "tui.select.up")) {
      if (this.filteredResults.length > 0) {
        this.selectedIndex =
          this.selectedIndex === 0 ? this.filteredResults.length - 1 : this.selectedIndex - 1;
        this.updateResults();
      }
      return;
    }
    if (this.keybindings.matches(data, "tui.select.down")) {
      if (this.filteredResults.length > 0) {
        this.selectedIndex =
          this.selectedIndex === this.filteredResults.length - 1 ? 0 : this.selectedIndex + 1;
        this.updateResults();
      }
      return;
    }
    if (this.keybindings.matches(data, "tui.select.confirm")) {
      this.submitQuery(this.query);
      return;
    }
    if (this.keybindings.matches(data, "tui.select.cancel")) {
      this.close(undefined);
      return;
    }
    this.prompt.handleInput(data);
  }

  private handleResultPointer(index: number, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.close(undefined);
      return;
    }
    if (intent.kind === "scroll") {
      this.selectedIndex = Math.max(
        0,
        Math.min(this.filteredResults.length - 1, this.selectedIndex + intent.delta),
      );
      this.updateResults();
      return;
    }
    const model = this.filteredResults[index];
    if (model === undefined) return;
    this.selectedIndex = index;
    this.updateResults();
    if (intent.kind === "activate") this.close(model.id);
  }
}

class LlamaView implements LlamaUi, Focusable {
  readonly pointerPolicy = "full" as const;
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager;
  private readonly searchCache = new Map<string, HuggingFaceModel[]>();
  private content: Component;
  private inputHandler: { handleInput?(data: string): void } | undefined;
  private inputTarget: Focusable | undefined;
  private progressPromise: Promise<void> | undefined;
  private progressResolver: (() => void) | undefined;
  private showingProgress = false;
  private isFocused = false;

  constructor(tui: TUI, theme: Theme, keybindings: KeybindingsManager) {
    this.tui = tui;
    this.theme = theme;
    this.keybindings = keybindings;
    const state = new AsyncStateView<void>({
      state: { status: "loading", message: "loading models" },
      theme: { loading: (text) => theme.fg("muted", text) },
    });
    this.content = modalComponent(state, {
      title: "llama.cpp models",
      theme,
      size: "large",
    });
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(value: boolean) {
    this.isFocused = value;
    if (this.inputTarget) this.inputTarget.focused = value;
  }

  private setContent(
    content: Component,
    inputHandler?: { handleInput?(data: string): void },
    inputTarget?: Focusable,
  ): void {
    if (this.inputTarget) this.inputTarget.focused = false;
    this.content.dispose?.();
    this.progressPromise = undefined;
    this.progressResolver = undefined;
    this.showingProgress = false;
    this.content = content;
    this.inputHandler = inputHandler;
    this.inputTarget = inputTarget;
    if (this.inputTarget) this.inputTarget.focused = this.isFocused;
    this.tui.requestRender();
  }

  showModels(serverUrl: string, models: LlamaModelInfo[]): Promise<LlamaManagerAction> {
    const sorted = [...models].toSorted((left, right) => {
      const loaded =
        Number(right.status.value === "loaded") - Number(left.status.value === "loaded");
      return loaded || left.id.localeCompare(right.id);
    });
    const items: PickerItem<LlamaManagerAction>[] = [
      ...sorted.map((model) => ({
        value: { type: "model" as const, model },
        label: model.id,
        description: modelDescription(model),
      })),
      {
        value: { type: "download" as const },
        label: "Download model…",
        description: "Hugging Face owner/repository[:quant]",
      },
    ];
    return new Promise((resolve) => {
      const picker = new SearchablePicker<LlamaManagerAction>({
        items,
        maxVisibleRows: Math.min(items.length, 12),
        theme: selectTheme(this.theme),
        layout: {
          minPrimaryColumnWidth: 36,
          maxPrimaryColumnWidth: 56,
          regionIdPrefix: "select-item",
        },
        legend: false,
        noMatches: "no models match this query",
        searchText: (item) =>
          item.description === undefined ? item.label : `${item.label} ${item.description}`,
        onSelect: ({ value }) => resolve(value),
        onCancel: () => resolve({ type: "close" }),
      });
      const body = modalBody(
        this.theme,
        [],
        [new Text(this.theme.fg("dim", serverUrl), 1, 0), new Spacer(1), picker],
      );
      this.setContent(
        modalComponent(body, {
          title: "llama.cpp models",
          theme: this.theme,
          size: "large",
          legend: pickerLegend(this.theme, "load/unload/download", "close"),
        }),
        picker,
      );
    });
  }

  select(title: string, options: string[]): Promise<string | undefined> {
    return new Promise((resolve) => {
      const heading = splitTitle(title);
      const picker = new Picker<string>({
        items: options.map((option) => ({ value: option, label: option })),
        maxVisibleRows: Math.min(options.length, 12),
        theme: selectTheme(this.theme),
        layout: { regionIdPrefix: "select-item" },
        legend: false,
        onSelect: ({ value }) => resolve(value),
        onCancel: () => resolve(undefined),
      });
      this.setContent(
        modalComponent(modalBody(this.theme, heading.details, [picker]), {
          title: heading.title,
          theme: this.theme,
          size: "large",
          legend: pickerLegend(this.theme, "select", "cancel"),
        }),
        picker,
      );
    });
  }

  confirm(title: string, message: string): Promise<boolean> {
    return new Promise((resolve) => {
      const dialog = new ConfirmDialog<boolean>({
        title,
        message,
        severity: "reversible",
        theme: this.theme,
        size: "large",
        confirmLabel: "Yes",
        cancelLabel: "No",
        defaultAction: "confirm",
        confirmValue: true,
        onResult: (result: ConfirmDialogResult<boolean>) => resolve(result.action === "confirm"),
      });
      this.setContent(preserveConfirmPointerIds(dialog), dialog);
    });
  }

  async connectionError(serverUrl: string, message: string): Promise<"retry" | "close"> {
    const choice = await this.select(`llama.cpp unavailable\n${serverUrl}\n\n${message}`, [
      "Retry",
      "Close",
    ]);
    return choice === "Retry" ? "retry" : "close";
  }

  searchModels(
    search: (query: string, signal: AbortSignal) => Promise<HuggingFaceModel[]>,
  ): Promise<string | undefined> {
    return new Promise((resolve) => {
      const component = new HuggingFaceSearch(
        this.tui,
        this.theme,
        this.keybindings,
        search,
        this.searchCache,
        resolve,
      );
      this.setContent(
        modalComponent(modalBody(this.theme, [], [component]), {
          title: "Download model",
          theme: this.theme,
          size: "large",
          legend: searchLegend(this.theme),
        }),
        component,
        component,
      );
    });
  }

  showStatus(title: string, message: string): void {
    const state = new AsyncStateView<void>({
      state: { status: "idle", message },
      theme: { muted: (text) => this.theme.fg("muted", text) },
    });
    this.setContent(modalComponent(state, { title, theme: this.theme, size: "large" }));
  }

  progress(state: ProgressState): Promise<void> {
    if (!this.progressPromise) {
      this.progressPromise = new Promise((resolve) => {
        this.progressResolver = resolve;
      });
    }
    this.showingProgress = true;
    this.updateProgress(state);
    return this.progressPromise;
  }

  updateProgress(state: ProgressState): void {
    if (!this.showingProgress) return;
    this.content.dispose?.();
    if (this.inputTarget) this.inputTarget.focused = false;
    this.inputTarget = undefined;
    const progress = new AsyncStateView<void>({
      state: {
        status: "loading",
        message: `${state.model} · ${state.message}`,
        ...(state.ratio === undefined ? {} : { progress: state.ratio * 100 }),
      },
      theme: { loading: (text) => this.theme.fg("muted", text) },
    });
    const body: Component[] = [progress];
    if (state.ratio !== undefined) {
      const available = 40;
      const filled = Math.round(Math.max(0, Math.min(1, state.ratio)) * available);
      body.push(
        new Text(
          this.theme.fg(
            "accent",
            `${"█".repeat(filled)}${"─".repeat(available - filled)} ${Math.round(state.ratio * 100)}%`,
          ),
          1,
          0,
        ),
      );
    }
    if (state.detail) body.push(new Text(this.theme.fg("dim", state.detail), 1, 0));
    this.content = modalComponent(modalBody(this.theme, [], body), {
      title: state.title,
      theme: this.theme,
      size: "large",
      legend: progressLegend(this.theme),
    });
    this.inputHandler = undefined;
    this.tui.requestRender();
  }

  handleInput(data: string): void {
    if (this.progressResolver && this.keybindings.matches(data, "tui.select.cancel")) {
      const resolve = this.progressResolver;
      this.progressPromise = undefined;
      this.progressResolver = undefined;
      resolve();
      return;
    }
    this.inputHandler?.handleInput?.(data);
    this.tui.requestRender();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.content.render(width, context);
  }

  invalidate(): void {
    this.content.invalidate();
  }
}

export async function showLlamaUi(
  ctx: ExtensionCommandContext,
  run: (ui: LlamaUi) => Promise<void>,
): Promise<void> {
  await ctx.ui.custom<void>(
    (tui, theme, keybindings, done) => {
      const view = new LlamaView(tui, theme, keybindings);
      const finish = async (): Promise<void> => {
        try {
          await run(view);
        } catch (error: unknown) {
          ctx.ui.notify(
            `llama: ${error instanceof Error ? error.message : String(error)}`,
            "error",
          );
        } finally {
          done();
        }
      };
      void finish();
      return view;
    },
    {
      overlay: true,
      overlayOptions: () =>
        modalOverlayOptions("large", {
          columns: process.stdout.columns,
          rows: process.stdout.rows,
        }),
    },
  );
}

export async function runWithProgress<T>(
  ui: LlamaUi,
  options: {
    title: string;
    model: string;
    initialMessage: string;
    cancelTitle: string;
    cancelMessage: string;
    run(signal: AbortSignal, update: (progress: LlamaProgress) => void): Promise<T>;
    cancel(): Promise<void>;
  },
): Promise<{ cancelled: true } | { cancelled: false; value: T }> {
  const controller = new AbortController();
  const state: ProgressState = {
    title: options.title,
    model: options.model,
    message: options.initialMessage,
  };
  let completed = false;
  const settled = options
    .run(controller.signal, (progress) => {
      Object.assign(state, progress);
      ui.updateProgress(state);
    })
    .then(
      (value) => {
        completed = true;
        return { ok: true as const, value };
      },
      (error: unknown) => {
        completed = true;
        return { ok: false as const, error };
      },
    );

  for (;;) {
    const outcome = await Promise.race([
      settled.then(() => "settled" as const),
      ui.progress(state).then(() => "stop" as const),
    ]);
    if (outcome === "settled") break;
    const stop = await ui.confirm(options.cancelTitle, options.cancelMessage);
    if (!stop || completed) continue;
    try {
      await options.cancel();
    } finally {
      controller.abort(new Error("Cancelled"));
    }
    await settled;
    return { cancelled: true };
  }

  const result = await settled;
  if (!result.ok) throw result.error;
  return { cancelled: false, value: result.value };
}
