import { type Api, type Model, modelsAreEqual } from "@synthryn/sypi-ai";
import {
  Container,
  type Focusable,
  fuzzyFilter,
  getKeybindings,
  type PointerIntent,
  Spacer,
  Text,
  type RenderContext,
  type TUI,
} from "@synthryn/sypi-tui";
import type { ModelRuntime } from "../../../core/model-runtime.ts";
import type { SettingsManager } from "../../../core/settings-manager.ts";
import { FocusScope } from "../../../core/tui/focus-scope.ts";
import { composeComponent } from "../../../core/tui/interaction.ts";
import { Picker } from "../../../core/tui/picker.ts";
import { TextPrompt } from "../../../core/tui/text-prompt.ts";
import { getModelSelectorSearchText } from "../model-search.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import {
  getProviderItems,
  fastModelMarker,
  fastModelPricingNotice,
  type ModelItem,
  type ModelPaneFocus,
  renderModelSelectorWorkspace,
} from "./model-selector-workspace.ts";

const MODEL_SPLIT_MIN_WIDTH = 72;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ModelSelectionResult = boolean | void | Promise<boolean | void>;

class ModelPaneController {
  private readonly routeInput: (data: string) => void;

  constructor(routeInput: (data: string) => void) {
    this.routeInput = routeInput;
  }

  render(): string[] {
    return [];
  }

  handleInput(data: string): void {
    this.routeInput(data);
  }

  invalidate(): void {}
}

/**
 * Component that renders a model selector with search
 */
export class ModelSelectorComponent extends Container implements Focusable {
  readonly pointerPolicy = "full" as const;
  private searchInput: TextPrompt;

  // Focusable implementation - propagate to searchInput for IME cursor positioning
  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.paneScope.focused = value;
    this.syncSearchFocus();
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
  private readonly framed: boolean;
  private providerFilter: string | undefined;
  private providerIndex = 0;
  private paneFocus: ModelPaneFocus = "models";
  private splitMode = false;
  private readonly paneScope: FocusScope;
  private modelPicker: Picker<ModelItem> | undefined;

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
    this.framed = framed;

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

    this.searchInput = new TextPrompt({
      theme,
      ...(initialSearchInput === undefined ? {} : { initialValue: initialSearchInput }),
      requestRender: () => this.tui.requestRender(),
      onSubmit: () => {
        const selected = this.filteredModels[this.selectedIndex];
        if (selected !== undefined) this.handleSelect(selected.model);
      },
      onCancel: () => {
        this.close();
        this.onCancelCallback();
      },
    });
    this.searchInput.focused = this.isFocused;
    this.addChild(
      composeComponent(this.searchInput, {
        childOwnership: "borrowed",
        render: (prompt, width, context) => prompt.renderViewport(width, 1, context),
      }),
    );

    this.paneScope = new FocusScope(
      [
        new ModelPaneController((data) => this.handleProviderPaneInput(data)),
        new ModelPaneController((data) => this.handleModelPaneInput(data)),
      ],
      {
        childOwnership: "owned",
        initialFocus: 1,
        onActiveChange: (index) => {
          this.paneFocus = index === 0 ? "providers" : "models";
          this.syncSearchFocus();
        },
      },
    );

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

  override render(width: number, context?: RenderContext): string[] {
    this.splitMode = this.framed && width >= MODEL_SPLIT_MIN_WIDTH;
    this.syncSearchFocus();
    if (this.splitMode) return this.renderWide(width, context);
    const lines = super.render(width, context);
    this.publishNarrowRegions(width, context);
    return lines;
  }

  private loadModelsFromSnapshot(): void {
    const models = this.modelRuntime.getAvailableSnapshot().map((model: Model<Api>) => ({
      provider: model.provider,
      id: model.id,
      model,
    }));
    this.allModels = this.sortModels(models);
    this.filteredModels = this.allModels;
    const providers = this.providerItems();
    const providerIndex = providers.findIndex((provider) => provider.id === this.providerFilter);
    if (providerIndex >= 0) {
      this.providerIndex = providerIndex;
    } else {
      this.providerFilter = undefined;
      this.providerIndex = 0;
    }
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

  private providerItems() {
    return getProviderItems(this.allModels);
  }

  private filterModels(query: string): void {
    const scopedModels =
      this.providerFilter === undefined
        ? this.allModels
        : this.allModels.filter((item) => item.provider === this.providerFilter);
    this.filteredModels = query
      ? fuzzyFilter(scopedModels, query, ({ id, provider, model }) =>
          getModelSelectorSearchText({ id, provider, name: model.name }),
        )
      : scopedModels;
    // When filtering by a query, move the selector to the top row so the best
    // match is highlighted. When the query is cleared, keep the current position
    // clamped to the (restored) list length.
    this.selectedIndex = query
      ? 0
      : Math.min(this.selectedIndex, Math.max(0, this.filteredModels.length - 1));
    this.updateList();
  }

  private updateList(): void {
    this.rebuildModelPicker();
    this.renderNarrowList();
  }

  private renderNarrowList(): void {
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
      const fastMarker = fastModelMarker(item.model);
      if (isSelected) {
        const prefix = theme.fg("accent", "→ ");
        const modelText = item.id;
        const providerBadge = theme.fg("muted", `[${item.provider}]`);
        const checkmark = isCurrent ? theme.fg("success", " ✓") : "";
        line = `${prefix + theme.fg("accent", modelText)}${fastMarker} ${providerBadge}${checkmark}`;
      } else {
        const modelText = `  ${item.id}`;
        const providerBadge = theme.fg("muted", `[${item.provider}]`);
        const checkmark = isCurrent ? theme.fg("success", " ✓") : "";
        line = `${modelText}${fastMarker} ${providerBadge}${checkmark}`;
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
      const pricingNotice = fastModelPricingNotice(selected.model);
      if (pricingNotice !== undefined) {
        this.listContainer.addChild(new Text(`  ${pricingNotice}`, 0, 0));
      }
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

  private publishNarrowRegions(width: number, context: RenderContext | undefined): void {
    if (context === undefined || this.filteredModels.length === 0) return;
    const maxVisible = 10;
    const startIndex = Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(maxVisible / 2),
        this.filteredModels.length - maxVisible,
      ),
    );
    const endIndex = Math.min(startIndex + maxVisible, this.filteredModels.length);
    const listRow = this.framed ? 4 : 6;
    for (let index = startIndex; index < endIndex; index += 1) {
      const item = this.filteredModels[index];
      if (item === undefined) continue;
      context.publish({
        id: `model-narrow-${item.provider}/${item.id}`,
        column: 0,
        row: listRow + index - startIndex,
        width: Math.max(1, Math.floor(width)),
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent): void => this.handleNarrowPointer(index, intent),
      });
    }
  }

  private handleNarrowPointer(index: number, intent: PointerIntent): void {
    if (this.closed || intent.copyMode === true) return;
    if (intent.kind === "dismiss") {
      this.close();
      this.onCancelCallback();
      return;
    }
    if (intent.kind === "scroll") {
      this.selectedIndex = index;
      this.moveModel(intent.delta, false);
      return;
    }
    if (intent.kind !== "hover" && intent.kind !== "activate") return;
    this.selectedIndex = index;
    this.updateList();
    if (intent.kind === "activate") {
      const item = this.filteredModels[index];
      if (item !== undefined) this.handleSelect(item.model);
    }
  }

  private renderWide(width: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    return renderModelSelectorWorkspace(
      safeWidth,
      context,
      this.searchInput.renderViewport(safeWidth, 1),
      {
        allModels: this.allModels,
        filteredModels: this.filteredModels,
        selectedIndex: this.selectedIndex,
        currentModel: this.currentModel,
        providerIndex: this.providerIndex,
        paneFocus: this.paneFocus,
        errorMessage: this.errorMessage,
        refreshStatusMessage: this.refreshStatusMessage,
        refreshStatusSuccess: this.refreshStatusSuccess,
        searchText: this.searchInput.getValue(),
      },
      {
        setPaneFocus: (focus) => this.setPaneFocus(focus),
        moveProvider: (delta) => this.moveProvider(delta, false),
        moveModel: (delta) => this.moveModel(delta, false),
        selectProvider: (index, id) => {
          this.providerIndex = index;
          this.providerFilter = id;
          this.filterModels(this.searchInput.getValue());
        },
        selectModel: (index) => {
          this.selectedIndex = index;
          this.updateList();
        },
        activateModel: (model) => this.handleSelect(model),
        dismiss: () => this.onCancelCallback(),
      },
    );
  }

  handleInput(keyData: string): void {
    if (this.splitMode) {
      this.handleSplitInput(keyData);
      return;
    }
    this.handleNarrowInput(keyData);
  }

  private handleSplitInput(keyData: string): void {
    const kb = getKeybindings();
    if (kb.matches(keyData, "tui.select.cancel")) {
      this.close();
      this.onCancelCallback();
      return;
    }
    if (kb.matches(keyData, "tui.input.tab") && keyData !== "\t") {
      this.paneScope.focusNext();
      return;
    }
    if (kb.matches(keyData, "tui.editor.cursorRight")) {
      this.setPaneFocus("models");
      return;
    }
    if (kb.matches(keyData, "tui.editor.cursorLeft")) {
      this.setPaneFocus("providers");
      return;
    }
    this.paneScope.handleInput(keyData);
  }

  private handleNarrowInput(keyData: string): void {
    const kb = getKeybindings();
    if (kb.matches(keyData, "tui.select.up")) {
      this.modelPicker?.handleInput(keyData);
    }
    // Down arrow - wrap to top when at bottom
    else if (kb.matches(keyData, "tui.select.down")) {
      this.modelPicker?.handleInput(keyData);
    }
    // Enter
    else if (kb.matches(keyData, "tui.select.confirm")) {
      this.modelPicker?.handleInput(keyData);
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

  private setPaneFocus(focus: ModelPaneFocus): void {
    this.paneScope.setActive(focus === "providers" ? 0 : 1);
    this.paneFocus = focus;
    this.syncSearchFocus();
  }

  private syncSearchFocus(): void {
    this.searchInput.focused = this.isFocused && (!this.splitMode || this.paneFocus === "models");
  }

  private handleProviderPaneInput(keyData: string): void {
    const keybindings = getKeybindings();
    if (keybindings.matches(keyData, "tui.select.up")) {
      this.moveProvider(-1);
      return;
    }
    if (keybindings.matches(keyData, "tui.select.down")) {
      this.moveProvider(1);
      return;
    }
    if (keybindings.matches(keyData, "tui.select.confirm")) {
      this.setPaneFocus("models");
      return;
    }
    this.updateSearch(keyData);
  }

  private handleModelPaneInput(keyData: string): void {
    const keybindings = getKeybindings();
    if (
      keybindings.matches(keyData, "tui.select.up") ||
      keybindings.matches(keyData, "tui.select.down") ||
      keybindings.matches(keyData, "tui.select.confirm")
    ) {
      this.modelPicker?.handleInput(keyData);
      return;
    }
    this.updateSearch(keyData);
  }

  private updateSearch(keyData: string): void {
    if (keyData === "\t" || keyData === "\u001b[Z") return;
    this.searchInput.handleInput(keyData);
    this.filterModels(this.searchInput.getValue());
  }

  private rebuildModelPicker(): void {
    this.modelPicker = new Picker<ModelItem>({
      items: this.filteredModels.map((item) => ({ value: item, label: item.id })),
      selectedIndex: this.selectedIndex,
      maxVisibleRows: 10,
      legend: false,
      onSelect: ({ value }) => this.handleSelect(value.model),
      onCancel: () => {
        this.close();
        this.onCancelCallback();
      },
      onSelectionChange: ({ index }) => {
        this.selectedIndex = index;
        this.renderNarrowList();
      },
    });
  }

  private moveProvider(delta: -1 | 1, wrap = true): void {
    const providers = this.providerItems();
    if (providers.length === 0) return;
    const target = this.providerIndex + delta;
    const next = wrap
      ? (target + providers.length) % providers.length
      : Math.max(0, Math.min(target, providers.length - 1));
    this.providerIndex = next;
    this.providerFilter = providers[next]?.id;
    this.filterModels(this.searchInput.getValue());
  }

  private moveModel(delta: -1 | 1, wrap = true): void {
    if (this.filteredModels.length === 0) return;
    const count = this.filteredModels.length;
    const target = this.selectedIndex + delta;
    this.selectedIndex = wrap ? (target + count) % count : Math.max(0, Math.min(target, count - 1));
    this.updateList();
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
