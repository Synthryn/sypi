import { type Api, type Model, modelsAreEqual } from "@synthryn/sypi-ai";
import {
  Container,
  type Focusable,
  fuzzyFilter,
  getKeybindings,
  Input,
  Spacer,
  Text,
  type TUI,
} from "@synthryn/sypi-tui";
import type { ModelRuntime } from "../../../core/model-runtime.ts";
import type { SettingsManager } from "../../../core/settings-manager.ts";
import { getModelSelectorSearchText } from "../model-search.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

interface ModelItem {
  provider: string;
  id: string;
  model: Model<Api>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ModelSelectionResult = boolean | void | Promise<boolean | void>;

/**
 * Component that renders a model selector with search
 */
export class ModelSelectorComponent extends Container implements Focusable {
  private searchInput: Input;

  // Focusable implementation - propagate to searchInput for IME cursor positioning
  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.searchInput.focused = value;
  }
  private listContainer: Container;
  private allModels: ModelItem[] = [];
  private filteredModels: ModelItem[] = [];
  private selectedIndex: number = 0;
  private currentModel: Model<Api> | undefined;
  private settingsManager: SettingsManager;
  private modelRuntime: ModelRuntime;
  private onSelectCallback: (model: Model<Api>) => ModelSelectionResult;
  private onCancelCallback: () => void;
  private errorMessage: string | undefined;
  private refreshStatusMessage = "Refreshing model catalogs…";
  private refreshStatusSuccess = false;
  private tui: TUI;
  private readonly refreshAbortController = new AbortController();
  private refreshTimeout?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(
    tui: TUI,
    currentModel: Model<Api> | undefined,
    settingsManager: SettingsManager,
    modelRuntime: ModelRuntime,
    onSelect: (model: Model<Api>) => ModelSelectionResult,
    onCancel: () => void,
    initialSearchInput?: string,
    framed = false,
  ) {
    super();

    this.tui = tui;
    this.currentModel = currentModel;
    this.settingsManager = settingsManager;
    this.modelRuntime = modelRuntime;
    this.onSelectCallback = onSelect;
    this.onCancelCallback = onCancel;

    // Inside a centered card modal the frame owns the chrome, so the internal
    // rules are suppressed; the anchored in-editor variant keeps them.
    if (!framed) {
      this.addChild(new DynamicBorder());
      this.addChild(new Spacer(1));
    }

    // Add hint about model filtering
    const hintText = "only showing models from configured providers; use /login to add providers";
    this.addChild(new Text(theme.fg("warning", hintText), 0, 0));
    this.addChild(new Spacer(1));

    // Create search input
    this.searchInput = new Input();
    if (initialSearchInput) {
      this.searchInput.setValue(initialSearchInput);
    }
    this.searchInput.onSubmit = () => {
      // Enter on search input selects the first filtered item
      const selected = this.filteredModels[this.selectedIndex];
      if (selected !== undefined) this.handleSelect(selected.model);
    };
    this.addChild(this.searchInput);

    this.addChild(new Spacer(1));

    // Create list container
    this.listContainer = new Container();
    this.addChild(this.listContainer);

    this.addChild(new Spacer(1));

    // Add bottom border
    if (!framed) {
      this.addChild(new DynamicBorder());
    }

    // Render the current snapshot immediately, then refresh in the background.
    this.loadModelsFromSnapshot();
    if (initialSearchInput) this.filterModels(initialSearchInput);
    else this.updateList();
    this.tui.requestRender();
    void this.refreshModels();
  }

  private loadModelsFromSnapshot(): void {
    const models = this.modelRuntime.getAvailableSnapshot().map((model: Model<Api>) => ({
      provider: model.provider,
      id: model.id,
      model,
    }));
    this.allModels = this.sortModels(models);
    this.filteredModels = this.allModels;
    const currentIndex = this.filteredModels.findIndex((item) =>
      modelsAreEqual(this.currentModel, item.model),
    );
    this.selectedIndex =
      currentIndex >= 0
        ? currentIndex
        : Math.min(this.selectedIndex, Math.max(0, this.filteredModels.length - 1));
  }

  private async refreshModels(): Promise<void> {
    const timeoutMs = 15_000;
    let timedOut = false;
    this.refreshTimeout = setTimeout(() => {
      timedOut = true;
      this.refreshAbortController.abort();
    }, timeoutMs);
    try {
      const result = await this.modelRuntime.refresh({
        signal: this.refreshAbortController.signal,
      });
      if (this.closed) return;
      this.refreshStatusMessage = "";
      if (result.aborted && timedOut) {
        this.errorMessage = "model refresh timed out; showing cached models";
      } else if (result.errors.size === 1) {
        this.errorMessage = `could not refresh ${result.errors.keys().next().value}; showing cached models`;
      } else if (result.errors.size > 1) {
        this.errorMessage = `could not refresh ${result.errors.size} model catalogs; showing cached models`;
      } else {
        this.errorMessage = this.modelRuntime.getError();
        if (!this.errorMessage) {
          this.refreshStatusMessage = "model catalogs refreshed";
          this.refreshStatusSuccess = true;
        }
      }
      this.loadModelsFromSnapshot();
      this.filterModels(this.searchInput.getValue());
      this.tui.requestRender();
    } catch (error) {
      if (this.closed) return;
      this.refreshStatusMessage = "";
      this.errorMessage = `model refresh failed: ${errorMessage(error)}; showing cached models`;
      this.filterModels(this.searchInput.getValue());
      this.tui.requestRender();
    } finally {
      if (this.refreshTimeout) clearTimeout(this.refreshTimeout);
    }
  }

  private close(): void {
    this.closed = true;
    if (this.refreshTimeout) clearTimeout(this.refreshTimeout);
    this.refreshAbortController.abort();
  }

  private sortModels(models: ModelItem[]): ModelItem[] {
    const sorted = [...models];
    // Sort: current model first, then by provider
    sorted.sort((a, b) => {
      const aIsCurrent = modelsAreEqual(this.currentModel, a.model);
      const bIsCurrent = modelsAreEqual(this.currentModel, b.model);
      if (aIsCurrent && !bIsCurrent) return -1;
      if (!aIsCurrent && bIsCurrent) return 1;
      return a.provider.localeCompare(b.provider);
    });
    return sorted;
  }

  private filterModels(query: string): void {
    this.filteredModels = query
      ? fuzzyFilter(this.allModels, query, ({ id, provider, model }) =>
          getModelSelectorSearchText({ id, provider, name: model.name }),
        )
      : this.allModels;
    // When filtering by a query, move the selector to the top row so the best
    // match is highlighted. When the query is cleared, keep the current position
    // clamped to the (restored) list length.
    this.selectedIndex = query
      ? 0
      : Math.min(this.selectedIndex, Math.max(0, this.filteredModels.length - 1));
    this.updateList();
  }

  private updateList(): void {
    this.listContainer.clear();

    const maxVisible = 10;
    const startIndex = Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(maxVisible / 2),
        this.filteredModels.length - maxVisible,
      ),
    );
    const endIndex = Math.min(startIndex + maxVisible, this.filteredModels.length);

    // Show visible slice of filtered models
    for (let i = startIndex; i < endIndex; i++) {
      const item = this.filteredModels[i];
      if (!item) continue;

      const isSelected = i === this.selectedIndex;
      const isCurrent = modelsAreEqual(this.currentModel, item.model);

      let line = "";
      if (isSelected) {
        const prefix = theme.fg("accent", "→ ");
        const modelText = item.id;
        const providerBadge = theme.fg("muted", `[${item.provider}]`);
        const checkmark = isCurrent ? theme.fg("success", " ✓") : "";
        line = `${prefix + theme.fg("accent", modelText)} ${providerBadge}${checkmark}`;
      } else {
        const modelText = `  ${item.id}`;
        const providerBadge = theme.fg("muted", `[${item.provider}]`);
        const checkmark = isCurrent ? theme.fg("success", " ✓") : "";
        line = `${modelText} ${providerBadge}${checkmark}`;
      }

      this.listContainer.addChild(new Text(line, 0, 0));
    }

    // Add scroll indicator if needed
    if (startIndex > 0 || endIndex < this.filteredModels.length) {
      const scrollInfo = theme.fg(
        "muted",
        `  (${this.selectedIndex + 1}/${this.filteredModels.length})`,
      );
      this.listContainer.addChild(new Text(scrollInfo, 0, 0));
    }

    // Show error message or "no results" if empty
    if (this.errorMessage) {
      // Show error in red
      const errorLines = this.errorMessage.split("\n");
      for (const line of errorLines) {
        this.listContainer.addChild(new Text(theme.fg("error", line), 0, 0));
      }
    } else if (this.filteredModels.length === 0) {
      const query = this.searchInput.getValue();
      const empty =
        query === "" ? "no models" : `no models matching "${query}" — backspace to clear`;
      this.listContainer.addChild(new Text(theme.fg("muted", `  ${empty}`), 0, 0));
    } else {
      const selected = this.filteredModels[this.selectedIndex];
      if (selected === undefined) return;
      this.listContainer.addChild(new Spacer(1));
      this.listContainer.addChild(
        new Text(theme.fg("muted", `  model: ${selected.model.name}`), 0, 0),
      );
    }
    if (this.refreshStatusMessage) {
      this.listContainer.addChild(new Spacer(1));
      this.listContainer.addChild(
        new Text(
          theme.fg(
            this.refreshStatusSuccess ? "success" : "muted",
            `  ${this.refreshStatusMessage}`,
          ),
          0,
          0,
        ),
      );
    }
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    // Up arrow - wrap to bottom when at top
    if (kb.matches(keyData, "tui.select.up")) {
      if (this.filteredModels.length === 0) return;
      this.selectedIndex =
        this.selectedIndex === 0 ? this.filteredModels.length - 1 : this.selectedIndex - 1;
      this.updateList();
    }
    // Down arrow - wrap to top when at bottom
    else if (kb.matches(keyData, "tui.select.down")) {
      if (this.filteredModels.length === 0) return;
      this.selectedIndex =
        this.selectedIndex === this.filteredModels.length - 1 ? 0 : this.selectedIndex + 1;
      this.updateList();
    }
    // Enter
    else if (kb.matches(keyData, "tui.select.confirm")) {
      const selectedModel = this.filteredModels[this.selectedIndex];
      if (selectedModel) {
        this.handleSelect(selectedModel.model);
      }
    }
    // Escape or Ctrl+C
    else if (kb.matches(keyData, "tui.select.cancel")) {
      this.close();
      this.onCancelCallback();
    }
    // Pass everything else to search input
    else {
      this.searchInput.handleInput(keyData);
      this.filterModels(this.searchInput.getValue());
    }
  }

  private handleSelect(model: Model<Api>): void {
    this.close();
    const result = this.onSelectCallback(model);
    const saveSelection = (accepted: boolean | void): void => {
      if (accepted !== false) {
        this.settingsManager.setDefaultModelAndProvider(model.provider, model.id);
      }
    };
    if (result instanceof Promise) {
      void result.then(saveSelection);
    } else {
      saveSelection(result);
    }
  }
}
