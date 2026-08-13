import {
  Container,
  type RenderContext,
  SelectList,
  type SettingItem,
  SettingsList,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { getSelectListTheme, getSettingsListTheme, theme } from "../theme/theme.ts";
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
import { SETTINGS_SUBMENU_SELECT_LIST_LAYOUT } from "./settings-submenus.ts";
import { buildSettingsRowCatalog } from "./settings-rows.ts";
import { applySettingChange } from "./settings-apply.ts";
import { categoryIconSet, formatSettingValue } from "./settings-selector-presentation.ts";
import { categoryInspectorLines, settingInspectorLines } from "./settings-selector-inspector.ts";
import {
  publishRailRegions,
  threePaneLabelsRow,
  twoPaneLabelsRow,
} from "./settings-selector-rail.ts";
import {
  settingsFooterLines,
  settingsPaneLine,
  settingsSearchFooterLines,
  settingsViewportRows,
  type SettingsFocus,
} from "./settings-selector-layout.ts";
import { renderNarrowPane, renderProfileFocusPane } from "./settings-selector-responsive.ts";

export type { SettingsCallbacks, SettingsConfig } from "./settings-config.ts";

const SETTINGS_SIDEBAR_MIN_COLUMNS = 88;
const SETTINGS_THREE_PANE_MIN_COLUMNS = 120;
const SETTINGS_SIDEBAR_COLUMNS = 26;
const SETTINGS_COLUMN_GUTTER = 3;

/**
 * Main settings selector component.
 */
export class SettingsSelectorComponent extends Container {
  private allItems: SettingItem[] = [];
  private readonly rebuildAllItems: () => void;
  private categoryList: SelectList;
  private settingsList: SettingsList;
  private activeCategory: SettingsCategory;
  private focus: SettingsFocus;
  private readonly categories: readonly SettingsCategory[];
  private readonly settingsTabMap: ReadonlyMap<string, SettingsTabContribution>;
  private readonly categoryById: Map<string, SettingsCategory>;
  private readonly changeSetting: (id: string, newValue: string) => void;
  private readonly categoryIcons: Readonly<Record<string, string>>;
  private profilesWorkspace: ProfileWorkspaceComponent | undefined;
  private searchPalette: SettingsSearchComponent | undefined;
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };

  constructor(config: SettingsConfig, callbacks: SettingsCallbacks) {
    super();
    const catalog = buildSettingsRowCatalog(config, callbacks);
    this.categories = settingsCategories(catalog.tabs).filter(
      (category) => category !== "debug" || config.debug !== undefined,
    );
    this.settingsTabMap = new Map(catalog.tabs.map((tab) => [tab.id, tab]));
    this.categoryById = new Map(catalog.categoryById);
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
    };
    this.rebuildAllItems();
    this.changeSetting = (id, newValue) =>
      applySettingChange(id, newValue, callbacks, catalog.contributions);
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
    this.categoryList = this.createCategoryList(callbacks);
    const initialItemId = deepLink?.settingId ?? this.itemsForCategory(this.activeCategory)[0]?.id;
    this.settingsList = this.createSettingsList(initialItemId);
  }

  getSettingsList(): SettingsList {
    return this.settingsList;
  }
  override render(width: number, context?: RenderContext): string[] {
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
    (this.focus === "categories" ? this.categoryList : this.settingsList).handleInput(data);
  }

  private contentCapturesInput(): boolean {
    if (this.focus !== "settings") return false;
    if (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) {
      return this.profilesWorkspace.isCapturingInput();
    }
    return this.settingsList.isSubmenuOpen();
  }

  private openSearchPalette(): void {
    this.searchPalette = new SettingsSearchComponent({
      items: this.allItems,
      categoryLabel: (id) => {
        const category = this.categoryById.get(id) ?? categorizeSetting(id);
        return `${this.categoryIcons[category] ?? "?"} ${settingsCategoryLabel(category, this.settingsTabMap)}`;
      },
      onSelect: (id) => this.jumpToSetting(id),
      onClose: () => {
        this.searchPalette = undefined;
      },
    });
  }

  private jumpToSetting(id: string): void {
    const category = this.categoryById.get(id) ?? categorizeSetting(id);
    if (!this.categories.includes(category)) return;
    this.searchPalette = undefined;
    this.activeCategory = category;
    this.categoryList.setSelectedIndex(this.categories.indexOf(category));
    if (
      category === "profiles" &&
      id.startsWith("profile:") &&
      this.profilesWorkspace !== undefined
    ) {
      this.profilesWorkspace.openField(id.slice("profile:".length));
      this.focus = "settings";
      return;
    }
    this.settingsList = this.createSettingsList(id);
    this.focus = "settings";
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
          },
        }),
      offset: (rows, columns = 0) => this.paneContext(context.offset(rows, columns), focus),
    };
  }

  private createCategoryList(callbacks: SettingsCallbacks): SelectList {
    const list = new SelectList(
      this.categories.map((category) => ({
        value: category,
        label: this.categoryDisplayLabel(category),
        description:
          category === "profiles" && this.profilesWorkspace !== undefined
            ? "profile workspace"
            : `${this.itemsForCategory(category).length} settings`,
      })),
      this.categories.length,
      getSelectListTheme(),
      { ...SETTINGS_SUBMENU_SELECT_LIST_LAYOUT, itemGap: 1 },
    );
    list.setSelectedIndex(this.categories.indexOf(this.activeCategory));
    list.onSelectionChange = (item) => this.selectCategory(item.value as SettingsCategory, false);
    list.onSelect = (item) => this.selectCategory(item.value as SettingsCategory, true);
    list.onCancel = callbacks.onCancel;
    return list;
  }

  private createSettingsList(initialItemId: string | undefined): SettingsList {
    // The pane shows exactly one category, already named in the title and the
    // pane label; the per-item group heading would repeat it a third time.
    const categoryLabel = settingsCategoryLabel(this.activeCategory, this.settingsTabMap);
    const items = this.itemsForCategory(this.activeCategory).map((item) => {
      if (item.group !== categoryLabel) return item;
      const { group: _group, ...withoutCategory } = item;
      return withoutCategory;
    });
    return new SettingsList(
      items,
      10,
      getSettingsListTheme(),
      this.changeSetting,
      () => {
        this.focus = "categories";
      },
      {
        enableSearch: true,
        showDescription: false,
        showHint: false,
        groupSpacing: 1,
        formatValue: formatSettingValue,
        ...(initialItemId === undefined ? {} : { initialItemId }),
      },
    );
  }

  private selectCategory(category: SettingsCategory, open: boolean): void {
    if (category !== this.activeCategory) {
      if (this.settingsList.isSubmenuOpen()) {
        // An open submenu may hold unsaved edits (JSON editors, add-rule
        // input); keep the pane and snap the category highlight back.
        this.categoryList.setSelectedIndex(this.categories.indexOf(this.activeCategory));
        return;
      }
      this.activeCategory = category;
      this.settingsList = this.createSettingsList(undefined);
    }
    if (open) this.focus = "settings";
  }

  /** Rebuild the current pane so dynamic rows (ruleset names, counts) refresh,
   *  keeping the cursor on the item it was on before the rebuild. */
  private refreshSettingsList(): void {
    this.rebuildAllItems();
    this.settingsList = this.createSettingsList(this.settingsList.selectedItemId());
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
    const lines = this.settingsList.render(width, context);
    return includeInspector && this.shouldRenderInlineInspector()
      ? [...lines, ...this.inspectorLines(width)]
      : lines;
  }

  private shouldRenderInlineInspector(): boolean {
    return (
      !(this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) &&
      !this.settingsList.isSubmenuOpen()
    );
  }

  private selectedSetting(): SettingItem | undefined {
    const selectedId = this.settingsList.selectedItemId();
    return selectedId === undefined
      ? undefined
      : this.allItems.find((item) => item.id === selectedId);
  }

  private inspectorLines(width: number): string[] {
    if (this.settingsList.isSubmenuOpen()) return [];
    return this.focus === "settings"
      ? this.settingInspectorLines(width)
      : this.categoryInspectorLines(width);
  }

  private settingInspectorLines(width: number): string[] {
    return settingInspectorLines({
      width,
      selected: this.selectedSetting(),
      categoryIcon: this.categoryIcons[this.activeCategory] ?? "?",
    });
  }

  private categoryInspectorLines(width: number): string[] {
    return categoryInspectorLines({
      width,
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
    } else {
      this.settingsList.setMaxVisible(visibleRows);
    }
  }

  private renderSearch(width: number, context?: RenderContext): string[] {
    const search = this.searchPalette;
    if (search === undefined) return [];
    const viewportRows = settingsViewportRows();
    const footer = settingsSearchFooterLines(width);

    if (width < SETTINGS_SIDEBAR_MIN_COLUMNS) {
      const header = [
        theme.bold(theme.fg("accent", truncateToWidth("settings · search", width, "…"))),
      ];
      const bodyRows = Math.max(1, viewportRows - header.length - footer.length);
      search.setMaxVisible(bodyRows);
      const results = search.render(width, context?.offset(header.length, 0));
      return [
        ...header,
        ...Array.from({ length: bodyRows }, (_, index) => results[index] ?? ""),
        ...footer,
      ];
    }

    if (width < SETTINGS_THREE_PANE_MIN_COLUMNS) {
      const sidebarWidth = Math.min(
        SETTINGS_SIDEBAR_COLUMNS,
        Math.max(20, Math.floor(width * 0.28)),
      );
      const searchWidth = Math.max(20, width - sidebarWidth - SETTINGS_COLUMN_GUTTER);
      const header = [
        theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
        twoPaneLabelsRow(sidebarWidth, searchWidth, false, "search all settings"),
      ];
      publishRailRegions(
        context,
        header.length - 1,
        sidebarWidth,
        searchWidth,
        () => {
          this.searchPalette = undefined;
          this.focus = "categories";
        },
        () => {
          this.focus = "settings";
        },
      );
      const bodyRows = Math.max(1, viewportRows - header.length - footer.length - 1);
      this.categoryList.setMaxVisible(bodyRows);
      search.setMaxVisible(bodyRows);
      const categories = this.categoryList.render(sidebarWidth);
      const results = search.render(
        searchWidth,
        context?.offset(header.length, sidebarWidth + SETTINGS_COLUMN_GUTTER),
      );
      const body = Array.from({ length: bodyRows }, (_, index) => {
        const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, false);
        const right = settingsPaneLine(results[index] ?? "", searchWidth, true);
        return `${left} ${theme.fg("borderMuted", "│")} ${right}`;
      });
      return [...header, ...body, "", ...footer];
    }

    const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(22, Math.floor(width * 0.22)));
    const detailWidth = Math.max(34, Math.floor(width * 0.34));
    const searchWidth = Math.max(
      24,
      width - sidebarWidth - detailWidth - SETTINGS_COLUMN_GUTTER * 2,
    );
    const header = [
      theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
      threePaneLabelsRow(sidebarWidth, searchWidth, detailWidth, false, "search all settings"),
    ];
    publishRailRegions(
      context,
      header.length - 1,
      sidebarWidth,
      searchWidth,
      () => {
        this.searchPalette = undefined;
        this.focus = "categories";
      },
      () => {
        this.focus = "settings";
      },
    );
    const bodyRows = Math.max(1, viewportRows - header.length - footer.length - 1);
    this.categoryList.setMaxVisible(bodyRows);
    search.setMaxVisible(bodyRows);
    const categories = this.categoryList.render(sidebarWidth);
    const results = search.render(
      searchWidth,
      context?.offset(header.length, sidebarWidth + SETTINGS_COLUMN_GUTTER),
    );
    const details = this.searchInspectorLines(detailWidth);
    const body = Array.from({ length: bodyRows }, (_, index) => {
      const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, false);
      const middle = settingsPaneLine(results[index] ?? "", searchWidth, true);
      const right = settingsPaneLine(details[index] ?? "", detailWidth, true);
      const separator = theme.fg("borderMuted", "│");
      const detailSeparator = theme.fg("borderAccent", "│");
      return `${left} ${separator} ${middle} ${detailSeparator} ${right}`;
    });
    return [...header, ...body, "", ...footer];
  }

  private searchInspectorLines(width: number): string[] {
    const selected = this.searchPalette?.getSelectedSetting();
    if (selected === undefined) return [];
    const category = this.categoryById.get(selected.id) ?? categorizeSetting(selected.id);
    return settingInspectorLines({
      width,
      selected,
      categoryIcon: this.categoryIcons[category] ?? "?",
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
    const viewportRows = settingsViewportRows();
    const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(20, Math.floor(width * 0.28)));
    const contentWidth = Math.max(20, width - sidebarWidth - SETTINGS_COLUMN_GUTTER);
    const inCategories = this.focus === "categories";
    const footer = settingsFooterLines({
      width,
      focus: this.focus,
      activeCategory: this.activeCategory,
      hasProfileWorkspace: this.profilesWorkspace !== undefined,
      submenuOpen: this.settingsList.isSubmenuOpen(),
    });
    const header = [
      theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
      twoPaneLabelsRow(
        sidebarWidth,
        contentWidth,
        inCategories,
        this.categoryDisplayLabel(this.activeCategory),
      ),
    ];
    publishRailRegions(
      context,
      header.length - 1,
      sidebarWidth,
      contentWidth,
      () => {
        this.focus = "categories";
      },
      () => {
        this.focus = "settings";
      },
    );
    const bodyRows = Math.max(1, viewportRows - header.length - footer.length - 1);
    this.setSettingsViewport(bodyRows, contentWidth, this.shouldRenderInlineInspector());
    this.categoryList.setMaxVisible(bodyRows);
    const categories = this.categoryList.render(
      sidebarWidth,
      context === undefined
        ? undefined
        : this.paneContext(context.offset(header.length, 0), "categories"),
    );
    const settings = this.settingsContent(
      contentWidth,
      context === undefined
        ? undefined
        : this.paneContext(context.offset(header.length, sidebarWidth + 3), "settings"),
    );
    const body: string[] = [];
    for (let index = 0; index < bodyRows; index += 1) {
      const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
      const right = settingsPaneLine(settings[index] ?? "", contentWidth, !inCategories);
      const border = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
      body.push(`${left} ${border} ${right}`);
    }
    return [...header, ...body, "", ...footer];
  }

  private renderThreePane(width: number, context?: RenderContext): string[] {
    const viewportRows = settingsViewportRows();
    const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(22, Math.floor(width * 0.22)));
    const detailWidth = Math.max(34, Math.floor(width * 0.34));
    const settingsWidth = Math.max(
      24,
      width - sidebarWidth - detailWidth - SETTINGS_COLUMN_GUTTER * 2,
    );
    const inCategories = this.focus === "categories";
    const fullMainPane =
      this.settingsList.isSubmenuOpen() ||
      (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined);
    const footer = settingsFooterLines({
      width,
      focus: this.focus,
      activeCategory: this.activeCategory,
      hasProfileWorkspace: this.profilesWorkspace !== undefined,
      submenuOpen: this.settingsList.isSubmenuOpen(),
    });
    const header = [
      theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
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
    publishRailRegions(
      context,
      header.length - 1,
      sidebarWidth,
      fullMainPane ? width - sidebarWidth - SETTINGS_COLUMN_GUTTER : settingsWidth,
      () => {
        this.focus = "categories";
      },
      () => {
        this.focus = "settings";
      },
    );
    const bodyRows = Math.max(1, viewportRows - header.length - footer.length - 1);
    this.categoryList.setMaxVisible(bodyRows);
    const categories = this.categoryList.render(
      sidebarWidth,
      context === undefined
        ? undefined
        : this.paneContext(context.offset(header.length, 0), "categories"),
    );
    const body: string[] = [];

    if (fullMainPane) {
      const mainWidth = width - sidebarWidth - SETTINGS_COLUMN_GUTTER;
      this.setSettingsViewport(bodyRows, mainWidth, false);
      const main = this.settingsContent(
        mainWidth,
        context === undefined
          ? undefined
          : this.paneContext(context.offset(header.length, sidebarWidth + 3), "settings"),
        false,
      );
      for (let index = 0; index < bodyRows; index += 1) {
        const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
        const right = settingsPaneLine(main[index] ?? "", mainWidth, !inCategories);
        const border = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
        body.push(`${left} ${border} ${right}`);
      }
    } else {
      this.setSettingsViewport(bodyRows, settingsWidth, false);
      const settings = this.settingsList.render(
        settingsWidth,
        context === undefined
          ? undefined
          : this.paneContext(
              context.offset(header.length, sidebarWidth + SETTINGS_COLUMN_GUTTER),
              "settings",
            ),
      );
      const details = this.inspectorLines(detailWidth);
      if (context !== undefined) {
        context
          .offset(
            header.length,
            sidebarWidth + SETTINGS_COLUMN_GUTTER + settingsWidth + SETTINGS_COLUMN_GUTTER,
          )
          .publish({
            id: "settings-inspector",
            column: 0,
            row: 0,
            width: detailWidth,
            height: bodyRows,
            handlePointer: (intent) => {
              if (intent.kind !== "dismiss") this.focus = "settings";
            },
          });
      }
      for (let index = 0; index < bodyRows; index += 1) {
        const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
        const middle = settingsPaneLine(settings[index] ?? "", settingsWidth, !inCategories);
        const right = settingsPaneLine(details[index] ?? "", detailWidth, !inCategories);
        const leftBorder = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
        const rightBorder = theme.fg(inCategories ? "borderMuted" : "borderAccent", "│");
        body.push(`${left} ${leftBorder} ${middle} ${rightBorder} ${right}`);
      }
    }

    return [...header, ...body, "", ...footer];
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
