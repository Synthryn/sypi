import {
  Container,
  type RenderContext,
  SelectList,
  type SettingItem,
  SettingsList,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { getSelectListTheme, getSettingsListTheme, theme } from "../theme/theme.ts";
import { padVisible } from "./profile-inspector.ts";
import { ProfileWorkspaceComponent } from "./profile-workspace.ts";
import {
  categorizeSetting,
  resolveSettingsDeepLink,
  settingsCategories,
  settingsCategoryLabel,
  type SettingsCategory,
} from "./settings-catalog.ts";

import type { SettingsCallbacks, SettingsConfig } from "./settings-config.ts";
import { SETTINGS_SUBMENU_SELECT_LIST_LAYOUT } from "./settings-submenus.ts";
import { buildSettingsRowCatalog } from "./settings-rows.ts";
import { applySettingChange } from "./settings-apply.ts";

export type { SettingsCallbacks, SettingsConfig } from "./settings-config.ts";

// Keep the split only when the content pane can carry a readable label,
// value, and description. At smaller widths the single-pane route preserves
// hierarchy instead of squeezing two unrelated columns together.
const SETTINGS_SIDEBAR_MIN_COLUMNS = 88;
const SETTINGS_SIDEBAR_COLUMNS = 26;
const SETTINGS_LIST_CHROME_ROWS = 2;

type SettingsFocus = "categories" | "settings";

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
  private readonly changeSetting: (id: string, newValue: string) => void;
  private profilesWorkspace: ProfileWorkspaceComponent | undefined;
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };

  constructor(config: SettingsConfig, callbacks: SettingsCallbacks) {
    super();

    const deepLink = resolveSettingsDeepLink(config.settingsDeepLink);
    const catalog = buildSettingsRowCatalog(config, callbacks);
    this.rebuildAllItems = () => {
      this.allItems = catalog.build(() => this.refreshSettingsList());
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
          });
    this.categoryList = this.createCategoryList(callbacks);
    const initialItemId = deepLink?.settingId ?? this.itemsForCategory(this.activeCategory)[0]?.id;
    this.settingsList = this.createSettingsList(initialItemId);
  }

  getSettingsList(): SettingsList {
    return this.settingsList;
  }

  override render(width: number, context?: RenderContext): string[] {
    return width < SETTINGS_SIDEBAR_MIN_COLUMNS
      ? this.renderNarrow(width, context)
      : this.renderWide(width, context);
  }

  handleInput(data: string): void {
    // Pane-switch keys are only ours while the pane shows a plain list; an
    // open submenu (or the profile editor) needs tab/arrows for itself.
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
    if (
      this.focus === "settings" &&
      this.activeCategory === "profiles" &&
      this.profilesWorkspace !== undefined
    ) {
      this.profilesWorkspace.handleInput(data);
      return;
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
      settingsCategories().map((category) => ({
        value: category,
        label: settingsCategoryLabel(category),
        description:
          category === "profiles" && this.profilesWorkspace !== undefined
            ? "profile workspace"
            : `${this.itemsForCategory(category).length} settings`,
      })),
      settingsCategories().length,
      getSelectListTheme(),
      SETTINGS_SUBMENU_SELECT_LIST_LAYOUT,
    );
    list.setSelectedIndex(settingsCategories().indexOf(this.activeCategory));
    list.onSelectionChange = (item) => this.selectCategory(item.value as SettingsCategory, false);
    list.onSelect = (item) => this.selectCategory(item.value as SettingsCategory, true);
    list.onCancel = callbacks.onCancel;
    return list;
  }

  private createSettingsList(initialItemId: string | undefined): SettingsList {
    // The pane shows exactly one category, already named in the title and the
    // pane label; the per-item group heading would repeat it a third time.
    const items = this.itemsForCategory(this.activeCategory).map(
      ({ group: _group, ...item }) => item,
    );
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
        ...(initialItemId === undefined ? {} : { initialItemId }),
      },
    );
  }

  private selectCategory(category: SettingsCategory, open: boolean): void {
    if (category !== this.activeCategory) {
      if (this.settingsList.isSubmenuOpen()) {
        // An open submenu may hold unsaved edits (JSON editors, add-rule
        // input); keep the pane and snap the category highlight back.
        this.categoryList.setSelectedIndex(settingsCategories().indexOf(this.activeCategory));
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
      (item) =>
        categorizeSetting(item.id) === category || item.group === settingsCategoryLabel(category),
    );
  }

  private settingsContent(width: number, context?: RenderContext): string[] {
    if (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) {
      return this.profilesWorkspace.render(width, context);
    }
    const lines = this.settingsList.render(width, context);
    return [...lines, ...this.settingsDetailLines(width)];
  }

  private selectedSetting(): SettingItem | undefined {
    const selectedId = this.settingsList.selectedItemId();
    return selectedId === undefined
      ? undefined
      : this.allItems.find((item) => item.id === selectedId);
  }

  private settingsDetailLines(width: number): string[] {
    if (this.focus !== "settings" || this.settingsList.isSubmenuOpen()) return [];
    const selected = this.selectedSetting();
    if (selected === undefined) return [];

    const safeWidth = Math.max(1, Math.floor(width));
    const description = selected.description ?? "no additional details";
    const title = truncateToWidth(
      theme.bold(theme.fg("accent", `${selected.label}  ${selected.currentValue}`)),
      safeWidth,
      "…",
    );
    const descriptionLines = wrapTextWithAnsi(description, Math.max(1, safeWidth - 2)).map((line) =>
      truncateToWidth(theme.fg("dim", `  ${line}`), safeWidth, "…"),
    );
    return ["", theme.fg("borderMuted", "─".repeat(safeWidth)), title, ...descriptionLines];
  }

  private setSettingsViewport(bodyRows: number, width: number): void {
    const detailRows = this.settingsDetailLines(width).length;
    const reservedRows = detailRows === 0 ? 0 : detailRows + SETTINGS_LIST_CHROME_ROWS;
    this.settingsList.setMaxVisible(Math.max(1, bodyRows - reservedRows));
  }

  private renderWide(width: number, context?: RenderContext): string[] {
    const viewportRows = settingsViewportRows();
    const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(20, Math.floor(width * 0.28)));
    const contentWidth = Math.max(20, width - sidebarWidth - 3);
    const inCategories = this.focus === "categories";
    const header = [
      theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
      this.paneLabelsRow(sidebarWidth, inCategories),
      "",
    ];
    const bodyRows = Math.max(1, viewportRows - header.length - 2);
    this.setSettingsViewport(bodyRows, contentWidth);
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
    // The gutter thickens against whichever pane is focused: a colour swap
    // alone leans on SGR faint (`faintPaneLine`), which some terminals render
    // identically to normal text, leaving tab with no visible effect.
    const bar = theme.fg("borderAccent", "│");
    const gutter = inCategories ? `${bar}│ ` : ` │${bar}`;
    const body: string[] = [];
    for (let index = 0; index < bodyRows; index += 1) {
      const left = inCategories
        ? (categories[index] ?? "")
        : this.faintPaneLine(categories[index] ?? "");
      const right = inCategories
        ? this.faintPaneLine(settings[index] ?? "")
        : (settings[index] ?? "");
      body.push(`${padVisible(left, sidebarWidth)}${gutter}${right}`);
    }
    return [...header, ...body, "", ...this.settingsFooterLines(width)];
  }

  private renderNarrow(width: number, context?: RenderContext): string[] {
    const viewportRows = settingsViewportRows();
    const inCategories = this.focus === "categories";
    const title = inCategories
      ? "settings · categories"
      : `settings · ${settingsCategoryLabel(this.activeCategory)}`;
    const header = [
      theme.bold(theme.fg("accent", truncateToWidth(title, width, ""))),
      theme.fg("dim", "─".repeat(width)),
      "",
    ];
    const footer = this.settingsFooterLines(width);
    const bodyRows = Math.max(1, viewportRows - header.length - footer.length - 1);
    this.setSettingsViewport(bodyRows, width);
    const contentContext =
      context === undefined
        ? undefined
        : this.paneContext(
            context.offset(header.length, 0),
            inCategories ? "categories" : "settings",
          );
    const lines = inCategories
      ? this.categoryList.render(width, contentContext)
      : this.settingsContent(width, contentContext);
    const body: string[] = [];
    for (let index = 0; index < bodyRows; index += 1) {
      body.push(lines[index] ?? "");
    }
    return [...header, ...body, "", ...footer];
  }

  /**
   * Pane anchor row: names each half of the split and marks the focused side
   * with the accent token. The receded side falls to dim, so the focus state
   * reads at a glance without needing the list arrows.
   */
  private paneLabelsRow(sidebarWidth: number, inCategories: boolean): string {
    const categoriesLabel = inCategories
      ? theme.bold(theme.fg("accent", "categories"))
      : theme.fg("dim", "categories");
    const contentLabel = inCategories
      ? theme.fg("dim", settingsCategoryLabel(this.activeCategory))
      : theme.bold(theme.fg("accent", settingsCategoryLabel(this.activeCategory)));
    return `${padVisible(categoriesLabel, sidebarWidth)} │ ${contentLabel}`;
  }

  /**
   * Recede one pane line with SGR faint. Wrapping the already-colored line
   * keeps every inner color (including the unthemed rows and the search box)
   * visible but washed out, so the focused pane's accent rows are the only
   * bright element. Blank lines stay untouched to avoid stray escapes. Full
   * resets (`\x1b[0m`) and intensity resets (`\x1b[22m`) inside the line would
   * cancel the faint, so each is re-armed right after it.
   */
  private faintPaneLine(line: string): string {
    if (line === "") return line;
    const rearmed = line
      .replaceAll("\x1b[0m", "\x1b[0m\x1b[2m")
      .replaceAll("\x1b[22m", "\x1b[22m\x1b[2m");
    return `\x1b[2m${rearmed}\x1b[22m`;
  }

  /** Pack complete action groups into as many terminal-width rows as needed. */
  private settingsFooterLines(width: number): string[] {
    const actions = this.footerActions();
    const safeWidth = Math.max(1, Math.floor(width));
    const lines: string[] = [];
    for (const action of actions) {
      const shown = truncateToWidth(action, safeWidth, "…");
      const previous = lines[lines.length - 1];
      if (previous !== undefined && visibleWidth(previous) + 2 + visibleWidth(shown) <= safeWidth) {
        lines[lines.length - 1] = `${previous}  ${shown}`;
      } else {
        lines.push(shown);
      }
    }
    return lines.map((line) => theme.fg("dim", line));
  }

  private footerActions(): readonly string[] {
    if (this.focus === "categories") return ["enter/click/→ open", "tab switch", "esc close"];
    if (this.activeCategory === "profiles" && this.profilesWorkspace !== undefined) {
      return ["enter/click choose", "tab/← categories", "esc back"];
    }
    if (this.settingsList.isSubmenuOpen()) return ["enter/click change", "esc back"];
    return ["enter/click change", "type to search", "tab/← categories", "esc back"];
  }
}

/** Viewport height of a fullscreen settings surface; unknown terminals fall back. */
function settingsViewportRows(): number {
  const rows = process.stdout.rows;
  if (typeof rows === "number" && Number.isFinite(rows) && rows > 0)
    return Math.max(8, Math.floor(rows));
  return 40;
}
