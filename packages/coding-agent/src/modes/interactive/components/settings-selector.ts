import {
  Container,
  getKeybindings,
  type RenderContext,
  type SettingItem,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { boardShell, type SettingsPanel } from "../../../core/tui/index.ts";
import { theme } from "../theme/theme.ts";
import { ProfileWorkspaceComponent } from "./profile-workspace.ts";
import { profileSettingRows } from "./profile-setting-rows.ts";
import { SettingsSearchComponent } from "./settings-search.ts";
import {
  categorizeSetting,
  resolveSettingsDeepLink,
  settingsCategories,
  settingsCategoryLabel,
  type SettingsCategory,
} from "./settings-catalog.ts";
import type { SettingsCallbacks, SettingsConfig } from "./settings-config.ts";
import type { SettingsTabContribution } from "../../../core/tui/settings-contributions.ts";
import { buildSettingsRowCatalog } from "./settings-rows.ts";
import { applySettingChange } from "./settings-apply.ts";
import { categoryIconSet } from "./settings-selector-presentation.ts";
import {
  createCategorySettingsPanel,
  createSettingsCategoryPanel,
  SettingsDirectContentController,
} from "./settings-direct-content.ts";
import { settingsWorkspaceInspectorLines } from "./settings-selector-inspector.ts";
import {
  publishRailRegions,
  threePaneLabelsRow,
  twoPaneLabelsRow,
} from "./settings-selector-rail.ts";
import {
  settingsFooterLines,
  settingsPaneLine,
  settingsViewportRows,
  type SettingsFocus,
} from "./settings-selector-layout.ts";
import { renderNarrowPane, renderProfileFocusPane } from "./settings-selector-responsive.ts";
import { renderSettingsTwoPane } from "./settings-selector-two-pane.ts";
import { withDebugModeRefresh } from "./settings-debug.ts";
import {
  renderSettingsSearch,
  SETTINGS_COLUMN_GUTTER,
  SETTINGS_SIDEBAR_COLUMNS,
  SETTINGS_SIDEBAR_MIN_COLUMNS,
  SETTINGS_THREE_PANE_MIN_COLUMNS,
} from "./settings-selector-search-layout.ts";

export type { SettingsCallbacks, SettingsConfig } from "./settings-config.ts";

export class SettingsSelectorComponent extends Container {
  private allItems: SettingItem[] = [];
  private readonly rebuildAllItems: () => void;
  private categoryList: SettingsPanel;
  private settingsList: SettingsPanel;
  private activeCategory: SettingsCategory;
  private focus: SettingsFocus;
  private categories: readonly SettingsCategory[];
  private readonly settingsTabMap: ReadonlyMap<string, SettingsTabContribution>;
  private readonly categoryById: Map<string, SettingsCategory>;
  private readonly directContent: SettingsDirectContentController;
  private readonly changeSetting: (id: string, newValue: string) => void;
  private readonly cancelSettings: () => void;
  private readonly categoryIcons: Readonly<Record<string, string>>;
  private profilesWorkspace: ProfileWorkspaceComponent | undefined;
  private searchPalette: SettingsSearchComponent | undefined;
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };

  constructor(config: SettingsConfig, callbacks: SettingsCallbacks) {
    super();
    const debug = config.debug;
    const liveDebug = withDebugModeRefresh(debug, (enabled) => this.refreshDebugMode(enabled));
    const catalog = buildSettingsRowCatalog(
      liveDebug === undefined ? config : { ...config, debug: liveDebug },
      callbacks,
    );
    this.categories = settingsCategories(catalog.tabs).filter(
      (category) => category !== "debug" || debug?.isEnabled() === true,
    );
    this.settingsTabMap = new Map(catalog.tabs.map((tab) => [tab.id, tab]));
    this.categoryById = new Map(catalog.categoryById);
    this.directContent = new SettingsDirectContentController(
      catalog.contentByCategory,
      () => config.extensions?.tui.requestRender(),
      () => {
        this.focus = "categories";
      },
    );
    const deepLink = resolveSettingsDeepLink(config.settingsDeepLink, new Set(this.categories));
    this.categoryIcons = categoryIconSet(catalog.tabs);
    this.rebuildAllItems = () => {
      const rows = catalog.build(() => this.refreshSettingsList());
      const profileRows =
        config.profiles === undefined
          ? []
          : profileSettingRows(config.profiles).map(({ item }) => item);
      for (const row of profileRows) this.categoryById.set(row.id, "profiles");
      this.allItems = [...rows, ...profileRows];
      const debugMode = this.allItems.find((item) => item.id === "debug-mode");
      if (debugMode !== undefined && liveDebug !== undefined) {
        debugMode.currentValue = liveDebug.isEnabled() ? "true" : "false";
      }
    };
    this.rebuildAllItems();
    this.changeSetting = (id, newValue) =>
      applySettingChange(id, newValue, callbacks, catalog.contributions);
    this.cancelSettings = callbacks.onCancel;
    this.activeCategory = deepLink?.category ?? "profiles";
    this.focus = deepLink === undefined ? "categories" : "settings";
    this.profilesWorkspace =
      config.profiles === undefined
        ? undefined
        : new ProfileWorkspaceComponent({
            ...config.profiles,
            onClose: () => {
              this.focus = "categories";
            },
            onFocusCategories: () => {
              this.focus = "categories";
            },
            onSearch: () => this.openSearchPalette(),
          });
    if (deepLink?.category === "profiles" && deepLink.settingId?.startsWith("profile:")) {
      this.profilesWorkspace?.openField(deepLink.settingId.slice("profile:".length));
    }
    this.categoryList = this.createCategoryList();
    const initialItemId = deepLink?.settingId ?? this.itemsForCategory(this.activeCategory)[0]?.id;
    this.settingsList = this.createSettingsList(initialItemId);
  }

  getSettingsList(): SettingsPanel {
    return this.settingsList;
  }

  override invalidate(): void {
    super.invalidate();
    this.categoryList.invalidate();
    this.settingsList.invalidate();
    this.directContent.invalidate();
  }

  dispose(): void {
    this.categoryList.dispose();
    this.settingsList.dispose();
    this.directContent.dispose();
  }

  override render(width: number, context?: RenderContext): string[] {
    this.syncPanelFocus();
    if (this.searchPalette !== undefined) return this.renderSearch(width, context);
    if (
      width < SETTINGS_THREE_PANE_MIN_COLUMNS &&
      this.activeCategory === "profiles" &&
      this.profilesWorkspace !== undefined &&
      this.focus === "settings"
    ) {
      return this.renderProfileFocus(width, context);
    }
    return width < SETTINGS_SIDEBAR_MIN_COLUMNS
      ? this.renderNarrow(width, context)
      : width < SETTINGS_THREE_PANE_MIN_COLUMNS
        ? this.renderTwoPane(width, context)
        : this.renderThreePane(width, context);
  }

  handleInput(data: string): void {
    this.syncPanelFocus();
    if (this.searchPalette !== undefined) {
      this.searchPalette.handleInput(data);
      return;
    }
    if (
      this.focus === "settings" &&
      this.activeCategory === "profiles" &&
      this.profilesWorkspace !== undefined
    ) {
      this.profilesWorkspace.handleInput(data);
      return;
    }
    if (this.focus === "settings" && this.directContent.has(this.activeCategory)) {
      if (data === "\u001b") {
        this.directContent.cancelOrDismiss(this.activeCategory, data);
        return;
      }
      this.directContent.handleInput(this.activeCategory, data);
      return;
    }
    if (!this.contentCapturesInput() && data === "/") {
      this.openSearchPalette();
      return;
    }
    if (!this.contentCapturesInput()) {
      if (data === "\t" || data === "\u001b[Z") {
        this.focus = this.focus === "categories" ? "settings" : "categories";
        return;
      }
      if (data === "\u001b[D") {
        this.focus = "categories";
        return;
      }
      if (data === "\u001b[C") {
        this.focus = "settings";
        return;
      }
    }
    if (this.focus === "categories") {
      const confirm = getKeybindings().matches(data, "tui.select.confirm");
      this.categoryList.handleInput(data);
      this.syncCategorySelection(confirm);
    } else {
      this.settingsList.handleInput(data);
    }
    this.syncPanelFocus();
  }

  private contentCapturesInput(): boolean {
    if (this.focus !== "settings") return false;
    if (this.directContent.has(this.activeCategory)) return true;
    if (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) {
      return this.profilesWorkspace.isCapturingInput();
    }
    return this.settingsList.isSubmenuOpen();
  }

  private openSearchPalette(): void {
    this.searchPalette = new SettingsSearchComponent({
      items: this.allItems.filter((item) =>
        this.categories.includes(this.categoryById.get(item.id) ?? categorizeSetting(item.id)),
      ),
      categoryLabel: (id) => {
        const category = this.categoryById.get(id) ?? categorizeSetting(id);
        return `${this.categoryIcons[category] ?? "?"} ${settingsCategoryLabel(category, this.settingsTabMap)}`;
      },
      onSelect: (id) => this.jumpToSetting(id),
      onClose: () => {
        this.searchPalette = undefined;
        this.replaceCategoryList();
      },
    });
  }

  private jumpToSetting(id: string): void {
    const category = this.categoryById.get(id) ?? categorizeSetting(id);
    if (!this.categories.includes(category)) return;
    this.searchPalette = undefined;
    this.activeCategory = category;
    this.replaceCategoryList();
    if (
      category === "profiles" &&
      id.startsWith("profile:") &&
      this.profilesWorkspace !== undefined
    ) {
      this.profilesWorkspace.openField(id.slice("profile:".length));
      this.focus = "settings";
      return;
    }
    this.replaceSettingsList(id);
    this.focus = "settings";
    this.syncPanelFocus();
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private paneContext(context: RenderContext, focus: SettingsFocus): RenderContext {
    return {
      publish: (region) =>
        context.publish({
          ...region,
          handlePointer: (intent) => {
            this.focus = focus;
            region.handlePointer(intent);
            if (focus === "categories") {
              this.syncCategorySelection(intent.kind === "activate");
            }
            this.syncPanelFocus();
          },
        }),
      offset: (rows, columns = 0) => this.paneContext(context.offset(rows, columns), focus),
    };
  }

  private createCategoryList(): SettingsPanel {
    return createSettingsCategoryPanel({
      categories: this.categories,
      selected: this.activeCategory,
      label: (category) => this.categoryDisplayLabel(category),
      description: (category) =>
        category === "profiles" && this.profilesWorkspace !== undefined
          ? "profile workspace"
          : (this.directContent.description(category) ??
            `${this.itemsForCategory(category).length} settings`),
      cancel: this.cancelSettings,
    });
  }

  private createSettingsList(initialItemId: string | undefined): SettingsPanel {
    const categoryLabel = settingsCategoryLabel(this.activeCategory, this.settingsTabMap);
    return createCategorySettingsPanel({
      items: this.itemsForCategory(this.activeCategory),
      categoryLabel,
      changeSetting: this.changeSetting,
      close: () => {
        this.focus = "categories";
      },
      ...(initialItemId === undefined ? {} : { initialItemId }),
    });
  }

  private replaceCategoryList(): void {
    const previous = this.categoryList;
    this.categoryList = this.createCategoryList();
    previous.dispose();
    this.syncPanelFocus();
  }

  private replaceSettingsList(initialItemId: string | undefined): void {
    const previous = this.settingsList;
    this.settingsList = this.createSettingsList(initialItemId);
    previous.dispose();
    this.syncPanelFocus();
  }

  private syncCategorySelection(open: boolean): void {
    const selectedId = this.categoryList.selectedItemId();
    const category = this.categories.find((candidate) => `category:${candidate}` === selectedId);
    if (category !== undefined) this.selectCategory(category, open);
  }

  private syncPanelFocus(): void {
    const searching = this.searchPalette !== undefined;
    this.categoryList.focused = !searching && this.focus === "categories";
    this.settingsList.focused = !searching && this.focus === "settings";
  }

  private selectCategory(category: SettingsCategory, open: boolean): void {
    if (category !== this.activeCategory) {
      if (this.settingsList.isSubmenuOpen()) {
        // An open submenu may hold unsaved edits (JSON editors, add-rule
        // input); keep the pane and snap the category highlight back.
        this.replaceCategoryList();
        return;
      }
      this.activeCategory = category;
      this.replaceSettingsList(undefined);
    }
    if (open) {
      this.focus = "settings";
      this.syncPanelFocus();
    }
  }

  private refreshSettingsList(): void {
    const selectedItemId = this.settingsList.selectedItemId();
    this.rebuildAllItems();
    this.replaceSettingsList(selectedItemId);
  }

  private refreshDebugMode(enabled: boolean): void {
    this.settingsList.updateValue("debug-mode", enabled ? "true" : "false");
    this.categories = settingsCategories([...this.settingsTabMap.values()]).filter(
      (category) => category !== "debug" || enabled,
    );
    this.replaceCategoryList();
  }

  private itemsForCategory(category: SettingsCategory): SettingItem[] {
    return this.allItems.filter(
      (item) => (this.categoryById.get(item.id) ?? categorizeSetting(item.id)) === category,
    );
  }

  private settingsContent(
    width: number,
    context?: RenderContext,
    includeInspector = true,
  ): string[] {
    if (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) {
      return this.profilesWorkspace.render(width, context);
    }
    if (this.directContent.has(this.activeCategory)) {
      return this.directContent.render(
        this.activeCategory,
        width,
        this.focus === "settings",
        context,
      );
    }
    const lines = this.settingsList.render(width, context);
    return includeInspector && this.shouldRenderInlineInspector()
      ? [...lines, ...this.inspectorLines(width)]
      : lines;
  }

  private shouldRenderInlineInspector(): boolean {
    return (
      !(this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) &&
      !this.directContent.has(this.activeCategory) &&
      !this.settingsList.isSubmenuOpen()
    );
  }

  private inspectorLines(width: number): string[] {
    return settingsWorkspaceInspectorLines({
      width,
      focus: this.focus,
      submenuOpen: this.settingsList.isSubmenuOpen(),
      selectedId: this.settingsList.selectedItemId(),
      items: this.allItems,
      categoryIcon: this.categoryIcons[this.activeCategory] ?? "?",
      count: this.itemsForCategory(this.activeCategory).length,
      label: this.categoryDisplayLabel(this.activeCategory),
      category: this.activeCategory,
      settingsTabMap: this.settingsTabMap,
    });
  }

  private setSettingsViewport(bodyRows: number, width: number, reserveInspector: boolean): void {
    const inspectorRows = reserveInspector ? this.inspectorLines(width).length : 0;
    const visibleRows = Math.max(1, bodyRows - inspectorRows);
    if (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) {
      this.profilesWorkspace.setMaxVisible(visibleRows);
    } else if (this.directContent.has(this.activeCategory)) {
      this.directContent.setViewportRows(
        this.activeCategory,
        visibleRows,
        this.focus === "settings",
      );
    } else {
      this.settingsList.setMaxVisible(visibleRows);
    }
  }

  private renderSearch(width: number, context?: RenderContext): string[] {
    const search = this.searchPalette;
    if (search === undefined) return [];
    return renderSettingsSearch({
      width,
      ...(context === undefined ? {} : { context }),
      search,
      categoryList: this.categoryList,
      categoryById: this.categoryById,
      categoryIcons: this.categoryIcons,
      close: () => {
        this.searchPalette = undefined;
        this.focus = "categories";
        this.replaceCategoryList();
      },
      focus: () => {
        this.focus = "settings";
      },
    });
  }

  private renderProfileFocus(width: number, context?: RenderContext): string[] {
    return renderProfileFocusPane({
      width,
      context,
      focus: this.focus,
      activeCategory: this.activeCategory,
      hasProfileWorkspace: this.profilesWorkspace !== undefined,
      workspace: this.profilesWorkspace,
    });
  }

  private renderTwoPane(width: number, context?: RenderContext): string[] {
    return renderSettingsTwoPane({
      width,
      context,
      focus: this.focus,
      activeCategory: this.activeCategory,
      categoryLabel: this.categoryDisplayLabel(this.activeCategory),
      hasProfileWorkspace: this.profilesWorkspace !== undefined,
      submenuOpen: this.settingsList.isSubmenuOpen(),
      contentOwnsFooter: this.focus === "settings" && this.directContent.has(this.activeCategory),
      categoryList: this.categoryList,
      focusPane: (focus) => {
        this.focus = focus;
      },
      setSettingsViewport: (bodyRows, contentWidth) =>
        this.setSettingsViewport(bodyRows, contentWidth, this.shouldRenderInlineInspector()),
      settingsContent: (contentWidth, contentContext) =>
        this.settingsContent(contentWidth, contentContext),
      paneContext: (paneContext, focus) => this.paneContext(paneContext, focus),
    });
  }

  private renderThreePane(width: number, context?: RenderContext): string[] {
    const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(22, Math.floor(width * 0.22)));
    const detailWidth = Math.max(34, Math.floor(width * 0.34));
    const settingsWidth = Math.max(
      24,
      width - sidebarWidth - detailWidth - SETTINGS_COLUMN_GUTTER * 2,
    );
    const inCategories = this.focus === "categories";
    const fullMainPane =
      this.settingsList.isSubmenuOpen() ||
      this.directContent.has(this.activeCategory) ||
      (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined);
    const footer = settingsFooterLines({
      width,
      focus: this.focus,
      activeCategory: this.activeCategory,
      hasProfileWorkspace: this.profilesWorkspace !== undefined,
      submenuOpen: this.settingsList.isSubmenuOpen(),
      contentOwnsFooter: this.focus === "settings" && this.directContent.has(this.activeCategory),
    });
    const renderBody = (
      _bodyWidth: number,
      bodyRows: number,
      bodyContext?: RenderContext,
    ): string[] => {
      const categories = this.categoryList.renderViewport(
        sidebarWidth,
        bodyRows,
        bodyContext === undefined ? undefined : this.paneContext(bodyContext, "categories"),
      );
      if (fullMainPane) {
        const mainWidth = width - sidebarWidth - SETTINGS_COLUMN_GUTTER;
        this.setSettingsViewport(bodyRows, mainWidth, false);
        const main = this.settingsContent(
          mainWidth,
          bodyContext === undefined
            ? undefined
            : this.paneContext(
                bodyContext.offset(0, sidebarWidth + SETTINGS_COLUMN_GUTTER),
                "settings",
              ),
          false,
        );
        return Array.from({ length: bodyRows }, (_, index) => {
          const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
          const right = settingsPaneLine(main[index] ?? "", mainWidth, !inCategories);
          const border = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
          return `${left} ${border} ${right}`;
        });
      }

      this.setSettingsViewport(bodyRows, settingsWidth, false);
      const settings = this.settingsList.renderViewport(
        settingsWidth,
        bodyRows,
        bodyContext === undefined
          ? undefined
          : this.paneContext(
              bodyContext.offset(0, sidebarWidth + SETTINGS_COLUMN_GUTTER),
              "settings",
            ),
      );
      const details = this.inspectorLines(detailWidth);
      bodyContext
        ?.offset(0, sidebarWidth + SETTINGS_COLUMN_GUTTER + settingsWidth + SETTINGS_COLUMN_GUTTER)
        .publish({
          id: "settings-inspector",
          column: 0,
          row: 0,
          width: detailWidth,
          height: bodyRows,
          clickOnly: true,
          handlePointer: (intent) => {
            if (intent.kind !== "dismiss") this.focus = "settings";
          },
        });
      return Array.from({ length: bodyRows }, (_, index) => {
        const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
        const middle = settingsPaneLine(settings[index] ?? "", settingsWidth, !inCategories);
        const right = settingsPaneLine(details[index] ?? "", detailWidth, !inCategories);
        const leftBorder = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
        const rightBorder = theme.fg(inCategories ? "borderMuted" : "borderAccent", "│");
        return `${left} ${leftBorder} ${middle} ${rightBorder} ${right}`;
      });
    };
    return boardShell({
      title: theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
      header: (_headerWidth, headerContext) => {
        publishRailRegions(
          headerContext,
          0,
          sidebarWidth,
          fullMainPane ? width - sidebarWidth - SETTINGS_COLUMN_GUTTER : settingsWidth,
          () => {
            this.focus = "categories";
          },
          () => {
            this.focus = "settings";
          },
        );
        return [
          fullMainPane
            ? twoPaneLabelsRow(
                sidebarWidth,
                width - sidebarWidth - SETTINGS_COLUMN_GUTTER,
                inCategories,
                this.categoryDisplayLabel(this.activeCategory),
              )
            : threePaneLabelsRow(
                sidebarWidth,
                settingsWidth,
                detailWidth,
                inCategories,
                this.categoryDisplayLabel(this.activeCategory),
              ),
        ];
      },
      body: {
        render: (bodyWidth, bodyContext) =>
          renderBody(bodyWidth, settingsViewportRows(), bodyContext),
        renderViewport: renderBody,
        invalidate: () => {
          this.categoryList.invalidate();
          this.settingsList.invalidate();
          this.directContent.invalidate();
        },
      },
      legend: () => ["", ...footer],
      placement: "full",
      childOwnership: "borrowed",
    }).renderViewport(width, settingsViewportRows(), context);
  }

  private renderNarrow(width: number, context?: RenderContext): string[] {
    return renderNarrowPane({
      width,
      context,
      focus: this.focus,
      activeCategory: this.activeCategory,
      categoryLabel: settingsCategoryLabel(this.activeCategory, this.settingsTabMap),
      hasProfileWorkspace: this.profilesWorkspace !== undefined,
      submenuOpen: this.settingsList.isSubmenuOpen(),
      contentOwnsFooter: this.focus === "settings" && this.directContent.has(this.activeCategory),
      categoryList: this.categoryList,
      setSettingsViewport: (bodyRows, paneWidth, reserveInspector) =>
        this.setSettingsViewport(
          bodyRows,
          paneWidth,
          reserveInspector && this.shouldRenderInlineInspector(),
        ),
      settingsContent: (paneWidth, paneContext) => this.settingsContent(paneWidth, paneContext),
      paneContext: (paneContext, focus) => this.paneContext(paneContext, focus),
    });
  }

  private categoryDisplayLabel(category: SettingsCategory): string {
    return `${this.categoryIcons[category] ?? "?"} ${settingsCategoryLabel(category, this.settingsTabMap)}`;
  }
}
