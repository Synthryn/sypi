import {
  type CancelClaim,
  type Component,
  type Focusable,
  type PointerPolicy,
  type RenderContext,
  type SettingItem,
  SettingsList,
  type SettingsListTheme,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { clampLines } from "./width.ts";

type LabelStyle = SettingsListTheme["label"];
type TextStyle = SettingsListTheme["description"];

export interface SettingsPanelTheme {
  readonly label?: LabelStyle;
  readonly value?: LabelStyle;
  readonly description?: TextStyle;
  readonly cursor?: string;
  readonly unfocusedCursor?: string;
  readonly hint?: TextStyle;
  readonly group?: TextStyle;
  readonly emptyState?: TextStyle;
  readonly noMatch?: TextStyle;
}

export interface SettingsPanelOptions {
  readonly items: readonly SettingItem[];
  readonly maxVisibleRows?: number;
  readonly theme?: SettingsPanelTheme;
  readonly onChange?: (id: string, newValue: string) => void;
  readonly onCancel?: () => void;
  readonly initialItemId?: string;
  readonly enableSearch?: boolean;
  readonly explicitSearch?: boolean;
  readonly groupSpacing?: number;
  readonly showDescription?: boolean;
  readonly showHint?: boolean;
  readonly formatValue?: (item: SettingItem) => string;
  readonly emptyStateMessage?: string;
  readonly noMatchMessage?: string;
}

const DEFAULT_MAX_VISIBLE_ROWS = 12;
const DEFAULT_CURSOR = "> ";
const DEFAULT_UNFOCUSED_CURSOR = "  ";

function normalizeDimension(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

function normalizeMessage(value: string | undefined, fallback: string): string {
  const message = value?.replace(/[\r\n]+/gu, " ").trim();
  return message === undefined || message === "" ? fallback : `  ${message}`;
}

function validateItems(items: readonly SettingItem[]): void {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.id.trim() === "") throw new RangeError("settings panel item ids must not be empty");
    if (ids.has(item.id)) throw new RangeError(`settings panel item id is duplicated: ${item.id}`);
    ids.add(item.id);
  }
}

/** Focusable extension-facing settings surface backed by the shared SettingsList. */
export class SettingsPanel implements Component, Focusable {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;
  private readonly panelTheme: SettingsPanelTheme;
  private readonly listTheme: SettingsListTheme;
  private readonly onChange: ((id: string, newValue: string) => void) | undefined;
  private readonly onCancel: (() => void) | undefined;
  private readonly formatValue: ((item: SettingItem) => string) | undefined;
  private readonly enableSearch: boolean;
  private readonly explicitSearch: boolean;
  private readonly groupSpacing: number | undefined;
  private readonly showDescription: boolean | undefined;
  private readonly showHint: boolean | undefined;
  private readonly emptyStateMessage: string | undefined;
  private readonly noMatchMessage: string | undefined;
  private sourceItems: SettingItem[];
  private list: SettingsList;
  private maxVisibleRowsValue: number;
  private activeSubmenu: Component | undefined;
  private hasFocus = true;
  private disposed = false;

  constructor(options: SettingsPanelOptions) {
    validateItems(options.items);
    this.panelTheme = options.theme ?? {};
    this.onChange = options.onChange;
    this.onCancel = options.onCancel;
    this.formatValue = options.formatValue;
    this.enableSearch = options.enableSearch ?? false;
    this.explicitSearch = options.explicitSearch ?? false;
    this.groupSpacing = options.groupSpacing;
    this.showDescription = options.showDescription;
    this.showHint = options.showHint;
    this.emptyStateMessage = options.emptyStateMessage;
    this.noMatchMessage = options.noMatchMessage;
    this.maxVisibleRowsValue = normalizeDimension(options.maxVisibleRows, DEFAULT_MAX_VISIBLE_ROWS);
    this.sourceItems = [...options.items];
    this.listTheme = this.createListTheme();
    this.updateFocusStyles();
    this.cancelClaim = {
      rung: "focused-layer",
      isActive: (): boolean => this.hasFocus && !this.disposed,
      settle: (): void => this.handleInput("\u001b"),
    };
    const inputLayer: TuiInputLayer = {
      pointerPolicy: "full",
      handleInput: (event: TuiInputEvent): void => {
        if (event.type === "key") {
          this.handleInput(event.data);
          return;
        }
        this.activeSubmenu?.inputLayer?.handleInput(event);
      },
    };
    Object.defineProperties(inputLayer, {
      pointerPolicy: {
        enumerable: true,
        get: (): PointerPolicy => (this.disposed ? "none" : "full"),
      },
      directPointer: {
        enumerable: true,
        get: (): boolean | undefined => this.activeSubmenu?.inputLayer?.directPointer,
      },
    });
    this.inputLayer = inputLayer;
    this.list = this.createList(options.initialItemId);
  }

  get pointerPolicy(): PointerPolicy {
    return this.disposed ? "none" : "full";
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(focused: boolean) {
    const next = !this.disposed && focused;
    if (next === this.hasFocus) return;
    this.hasFocus = next;
    this.updateFocusStyles();
    this.invalidate();
  }

  get items(): readonly SettingItem[] {
    return this.sourceItems;
  }

  get maxVisibleRows(): number {
    return this.maxVisibleRowsValue;
  }

  selectedItemId(): string | undefined {
    return this.list.selectedItemId();
  }

  getItem(id: string): SettingItem | undefined {
    return this.sourceItems.find((item) => item.id === id);
  }

  getValue(id: string): string | undefined {
    return this.getItem(id)?.currentValue;
  }

  isSearching(): boolean {
    return this.list.isSearching();
  }

  isSubmenuOpen(): boolean {
    return this.list.isSubmenuOpen();
  }

  beginSearch(): void {
    if (this.disposed) return;
    this.list.beginSearch();
    this.invalidate();
  }

  clearSearch(): void {
    if (this.disposed) return;
    this.list.clearSearch();
    this.invalidate();
  }

  updateValue(id: string, newValue: string): boolean {
    if (this.disposed) return false;
    const item = this.getItem(id);
    if (item === undefined) return false;
    item.currentValue = newValue;
    this.list.updateValue(id, newValue);
    this.invalidate();
    return true;
  }

  setItems(items: readonly SettingItem[]): void {
    if (this.disposed) return;
    validateItems(items);
    const selectedItemId = this.selectedItemId();
    this.disposeActiveSubmenu();
    this.sourceItems = [...items];
    this.list = this.createList(selectedItemId);
    this.invalidate();
  }

  setMaxVisible(rows: number): void {
    if (this.disposed) return;
    this.maxVisibleRowsValue = normalizeDimension(rows, DEFAULT_MAX_VISIBLE_ROWS);
    this.list.setMaxVisible(this.maxVisibleRowsValue);
    this.invalidate();
  }

  handleInput(data: string): void {
    if (this.disposed || !this.hasFocus) return;
    this.list.handleInput(data);
  }

  render(width: number, context?: RenderContext): string[] {
    if (this.disposed) return [];
    const columns = normalizeDimension(width, 1);
    this.list.setMaxVisible(this.maxVisibleRowsValue);
    return clampLines(this.list.render(columns, this.focusContext(context)), columns);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    if (this.disposed) return [];
    const columns = normalizeDimension(width, 1);
    const viewportRows = normalizeDimension(rows, 1);
    this.list.setMaxVisible(viewportRows);
    return clampLines(
      this.list.render(columns, this.focusContext(context)).slice(0, viewportRows),
      columns,
    );
  }

  invalidate(): void {
    if (!this.disposed) this.list.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hasFocus = false;
    this.disposeActiveSubmenu();
    this.list.invalidate();
  }

  private createListTheme(): SettingsListTheme {
    return {
      label: (text, selected): string =>
        this.panelTheme.label?.(text, selected && this.hasFocus) ?? text,
      value: (text, selected): string =>
        this.panelTheme.value?.(text, selected && this.hasFocus) ?? text,
      description: (text): string => this.panelTheme.description?.(text) ?? text,
      cursor: DEFAULT_CURSOR,
      hint: (text): string => this.renderHint(text),
      group: (text): string =>
        this.panelTheme.group?.(text) ?? this.panelTheme.hint?.(text) ?? text,
    };
  }

  private renderHint(text: string): string {
    const normalized = text.trim();
    if (normalized === "no settings available") {
      const message = normalizeMessage(this.emptyStateMessage, normalized);
      return this.panelTheme.emptyState?.(message) ?? this.panelTheme.hint?.(message) ?? message;
    }
    if (normalized === "no matching settings") {
      const message = normalizeMessage(this.noMatchMessage, normalized);
      return this.panelTheme.noMatch?.(message) ?? this.panelTheme.hint?.(message) ?? message;
    }
    return this.panelTheme.hint?.(text) ?? text;
  }

  private updateFocusStyles(): void {
    this.listTheme.cursor = this.hasFocus
      ? (this.panelTheme.cursor ?? DEFAULT_CURSOR)
      : (this.panelTheme.unfocusedCursor ?? DEFAULT_UNFOCUSED_CURSOR);
  }

  private createList(initialItemId: string | undefined): SettingsList {
    const list = new SettingsList(
      this.decorateItems(),
      this.maxVisibleRowsValue,
      this.listTheme,
      () => {},
      (): void => {
        if (!this.disposed) this.onCancel?.();
      },
      {
        enableSearch: this.enableSearch,
        explicitSearch: this.explicitSearch,
        ...(initialItemId === undefined ? {} : { initialItemId }),
        ...(this.groupSpacing === undefined ? {} : { groupSpacing: this.groupSpacing }),
        ...(this.showDescription === undefined ? {} : { showDescription: this.showDescription }),
        ...(this.showHint === undefined ? {} : { showHint: this.showHint }),
        ...(this.formatValue === undefined
          ? {}
          : {
              formatValue: (item: SettingItem): string =>
                this.formatValue?.(this.getItem(item.id) ?? item) ?? item.currentValue,
            }),
      },
    );
    return list;
  }

  private decorateItems(): SettingItem[] {
    return this.sourceItems.map((item) => {
      const submenu = item.submenu;
      const decorated: SettingItem = {
        ...item,
        onChange: (newValue: string): void => {
          item.currentValue = newValue;
          item.onChange?.(newValue);
          this.onChange?.(item.id, newValue);
        },
      };
      if (submenu !== undefined) {
        decorated.submenu = (currentValue, done): Component => {
          const child = submenu(currentValue, (selectedValue?: string): void => {
            this.disposeActiveSubmenu();
            done(selectedValue);
          });
          this.activeSubmenu = child;
          return child;
        };
      }
      return decorated;
    });
  }

  private disposeActiveSubmenu(): void {
    const submenu = this.activeSubmenu;
    this.activeSubmenu = undefined;
    submenu?.dispose?.();
  }

  private focusContext(context: RenderContext | undefined): RenderContext | undefined {
    if (context === undefined) return undefined;
    return {
      publish: (region): void => {
        context.publish({
          ...region,
          handlePointer: (intent): void => {
            if (intent.kind !== "dismiss" && intent.copyMode !== true) this.focused = true;
            region.handlePointer(intent);
          },
        });
      },
      offset: (rows, columns = 0): RenderContext =>
        this.focusContext(context.offset(rows, columns)) ?? context,
      ...(context.setBounds === undefined
        ? {}
        : {
            setBounds: (
              bounds: Parameters<NonNullable<RenderContext["setBounds"]>>[0],
              anchor: Parameters<NonNullable<RenderContext["setBounds"]>>[1],
            ): void => {
              context.setBounds?.(bounds, anchor);
            },
          }),
    };
  }
}

export type { SettingItem, SettingsListTheme };
