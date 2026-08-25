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
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { composeComponent } from "../../core/tui/interaction.ts";
import { TextPrompt } from "../../core/tui/text-prompt.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { HuggingFaceModel } from "./huggingface.ts";

function compactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(value);
}

class HuggingFaceResultRow implements Component {
  private readonly text: Text;
  private readonly modelId: string;
  private readonly id: string;
  private readonly onPointer: (modelId: string, intent: PointerIntent) => void;

  constructor(
    modelId: string,
    line: string,
    onPointer: (modelId: string, intent: PointerIntent) => void,
  ) {
    this.modelId = modelId;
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
      handlePointer: (intent) => this.onPointer(this.modelId, intent),
    });
    return lines;
  }
}

export class HuggingFaceSearch extends Container implements Focusable {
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
          model.id,
          index === this.selectedIndex
            ? this.theme.fg("accent", `${prefix}${model.id}  ${details}`)
            : `${prefix}${model.id}${this.theme.fg("muted", `  ${details}`)}`,
          (modelId, intent) => this.handleResultPointer(modelId, intent),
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

  private handleResultPointer(modelId: string, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.close(undefined);
      return;
    }
    const index = this.filteredResults.findIndex((model) => model.id === modelId);
    if (index === -1) return;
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
    if (intent.kind === "activate") this.close(modelId);
  }
}
