import { createElement, mount, type AppSource, type MountedApp, type UIElement } from "@sytui/jsx";
import { getKeybindings } from "./keybindings.ts";
import type { TuiInputEvent, TuiInputLayer } from "./input-authority.ts";
import type { PointerIntent, RenderContext } from "./pointer-regions.ts";
import {
  type SettingItem,
  type SettingsListOptions,
  type SettingsListTheme,
} from "./components/settings-list.ts";
import type { Component } from "./tui.ts";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "./utils.ts";

const DEFAULT_VIEWPORT_WIDTH = 80;
const MAX_SURFACE_ITEMS = 1024;
const MAX_SURFACE_ERROR_LENGTH = 160;

/** Application-owned choice between the established and SyTUI-backed paths. */
export interface SyPiSurfaceSwitchOptions {
  readonly useSyTui: boolean;
  readonly legacy: Component;
  readonly settings: SyTuiSettingsSurfaceOptions;
}

/** The bounded scalar-settings surface adopted for the first SyTUI integration. */
export interface SyTuiSettingsSurfaceOptions {
  readonly items: readonly SettingItem[];
  readonly maxVisible: number;
  readonly theme: SettingsListTheme;
  readonly onChange: (id: string, newValue: string) => void;
  readonly onCancel: () => void;
  readonly initialItemId?: string;
  readonly display?: Pick<SettingsListOptions, "groupSpacing" | "showDescription" | "showHint">;
}

/**
 * Select the application-owned implementation without reading process state.
 * The legacy component remains the exact rollback object when the switch is off.
 */
export function createSyPiSettingsSurface(options: SyPiSurfaceSwitchOptions): Component {
  return options.useSyTui ? new SyTuiSettingsSurface(options.settings) : options.legacy;
}

/**
 * Public-package adapter for scalar settings. It renders a value-only JSX tree;
 * the surrounding SyPi TUI still owns terminal input, bytes, and restoration.
 */
export class SyTuiSettingsSurface implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };

  readonly #source: SettingsSurfaceSource;
  readonly #mount: MountedApp<SettingsSurfaceState>;
  #disposed = false;

  constructor(options: SyTuiSettingsSurfaceOptions) {
    validateOptions(options);
    this.#source = new SettingsSurfaceSource(options);
    this.#mount = mount(this.#source);
  }

  render(width: number, context?: RenderContext): string[] {
    if (this.#disposed) return [];
    const viewportWidth = normalizeWidth(width);
    const state = this.#source.state;
    if (state.width !== viewportWidth) {
      this.refresh({ ...state, width: viewportWidth });
    }

    const rows = buildRows(this.#source.state);
    for (const [row, entry] of rows.entries()) {
      if (entry.itemIndex === undefined) continue;
      const itemIndex = entry.itemIndex;
      const itemId = this.#source.state.items[itemIndex]?.id ?? String(row);
      context?.publish({
        id: `sytui-settings-item-${itemId}`,
        column: 0,
        row,
        width: Math.max(1, viewportWidth),
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent) => this.handlePointerIntent(itemIndex, intent),
      });
    }

    return flattenText(this.#mount.snapshot.element);
  }

  handleInput(data: string): void {
    this.handleKey(data);
  }

  invalidate(): void {
    if (!this.#disposed) this.refresh(this.#source.state);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#mount.dispose();
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleKey(event.data);
      return;
    }

    const rows = buildRows(this.#source.state);
    const entry = rows[event.row];
    if (entry?.itemIndex === undefined) return;
    this.handlePointerIntent(entry.itemIndex, pointerIntentFromInput(event));
  }

  private handleKey(data: string): void {
    const keybindings = getKeybindings();
    const state = this.#source.state;
    if (keybindings.matches(data, "tui.select.up")) {
      this.moveSelection(-1);
    } else if (keybindings.matches(data, "tui.select.down")) {
      this.moveSelection(1);
    } else if (keybindings.matches(data, "tui.select.pageUp")) {
      this.moveSelection(-this.pageSize(), false);
    } else if (keybindings.matches(data, "tui.select.pageDown")) {
      this.moveSelection(this.pageSize(), false);
    } else if (keybindings.matches(data, "tui.select.confirm") || data === " ") {
      this.activateSelection();
    } else if (keybindings.matches(data, "tui.select.cancel")) {
      this.#source.onCancel();
    } else if (state.error !== null) {
      this.refresh({ ...state, error: null });
    }
  }

  private handlePointerIntent(index: number, intent: PointerIntent): void {
    switch (intent.kind) {
      case "hover":
        this.selectIndex(index);
        return;
      case "activate":
        this.selectIndex(index);
        this.activateSelection();
        return;
      case "dismiss":
        this.#source.onCancel();
        return;
      case "scroll":
        this.moveSelection(intent.delta, false);
        return;
      case "drag":
        this.selectIndex(index);
        return;
    }
  }

  private moveSelection(delta: number, wrap = true): void {
    const itemCount = this.#source.state.items.length;
    if (itemCount === 0) return;
    const next = this.#source.state.selectedIndex + Math.trunc(delta);
    const selectedIndex = wrap
      ? next < 0
        ? itemCount - 1
        : next >= itemCount
          ? 0
          : next
      : Math.max(0, Math.min(next, itemCount - 1));
    this.selectIndex(selectedIndex);
  }

  private selectIndex(index: number): void {
    const itemCount = this.#source.state.items.length;
    if (itemCount === 0) return;
    const selectedIndex = Math.max(0, Math.min(Math.trunc(index), itemCount - 1));
    if (selectedIndex === this.#source.state.selectedIndex && this.#source.state.error === null)
      return;
    this.refresh({ ...this.#source.state, selectedIndex, error: null });
  }

  private activateSelection(): void {
    const state = this.#source.state;
    const item = state.items[state.selectedIndex];
    if (item === undefined || item.values.length === 0) return;

    const currentIndex = item.values.indexOf(item.currentValue);
    const nextValue = item.values[(currentIndex + 1) % item.values.length];
    if (nextValue === undefined) return;

    try {
      if (item.onChange !== undefined) item.onChange(nextValue);
      else this.#source.onChange(item.id, nextValue);
    } catch (cause: unknown) {
      this.refresh({ ...state, error: formatSurfaceError(cause) });
      return;
    }

    const items = state.items.map((candidate, index) =>
      index === state.selectedIndex ? { ...candidate, currentValue: nextValue } : candidate,
    );
    this.refresh({ ...state, items, error: null });
  }

  private pageSize(): number {
    const range = visibleRange(this.#source.state);
    return Math.max(1, range.endIndex - range.startIndex);
  }

  private refresh(state: SettingsSurfaceState): void {
    const previous = this.#source.state;
    this.#source.setState(state);
    const result = this.#mount.refresh();
    if (result.ok) return;

    this.#source.setState(previous);
    const restored = this.#mount.refresh();
    if (!restored.ok) throw new Error("sytui settings: failed to restore the previous surface");
  }
}

interface SurfaceItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly currentValue: string;
  readonly values: readonly string[];
  readonly group?: string;
  readonly onChange?: (newValue: string) => void;
}

interface SettingsSurfaceState {
  readonly items: readonly SurfaceItem[];
  readonly selectedIndex: number;
  readonly width: number;
  readonly error: string | null;
  readonly theme: SettingsListTheme;
  readonly maxVisible: number;
  readonly groupSpacing: number;
  readonly showDescription: boolean;
  readonly showHint: boolean;
}

interface SurfaceRow {
  readonly text: string;
  readonly itemIndex?: number;
}

class SettingsSurfaceSource implements AppSource<SettingsSurfaceState> {
  readonly onChange: (id: string, newValue: string) => void;
  readonly onCancel: () => void;
  #disposed = false;
  #state: SettingsSurfaceState;

  constructor(options: SyTuiSettingsSurfaceOptions) {
    this.onChange = options.onChange;
    this.onCancel = options.onCancel;
    const display = options.display ?? {};
    this.#state = {
      items: Object.freeze(options.items.map(cloneItem)),
      selectedIndex: selectedIndexFor(options.items, options.initialItemId),
      width: DEFAULT_VIEWPORT_WIDTH,
      error: null,
      theme: options.theme,
      maxVisible: Math.max(1, Math.floor(options.maxVisible)),
      groupSpacing: normalizeNonNegative(display.groupSpacing),
      showDescription: display.showDescription ?? true,
      showHint: display.showHint ?? true,
    };
  }

  get state(): SettingsSurfaceState {
    return this.#state;
  }

  getSnapshot(): SettingsSurfaceState {
    return this.#state;
  }

  subscribe(_listener: () => void): () => void {
    return () => undefined;
  }

  render(state: SettingsSurfaceState): UIElement {
    if (this.#disposed) return createElement("view", { label: "settings" });
    const children = buildRows(state).map((row) =>
      createElement("text", { selectable: true, text: row.text }),
    );
    return createElement("view", { label: "settings" }, children);
  }

  setState(state: SettingsSurfaceState): void {
    this.#state = state;
  }

  dispose(): void {
    this.#disposed = true;
  }
}

function validateOptions(options: SyTuiSettingsSurfaceOptions): void {
  if (!Number.isFinite(options.maxVisible) || options.maxVisible < 1) {
    throw new RangeError("sytui settings: maxVisible must be positive");
  }
  if (options.items.length > MAX_SURFACE_ITEMS) {
    throw new RangeError(`sytui settings: at most ${MAX_SURFACE_ITEMS} items are supported`);
  }
  const ids = new Set<string>();
  for (const item of options.items) {
    if (item.id.length === 0 || item.id.length > 128) {
      throw new RangeError("sytui settings: item IDs must be bounded and non-empty");
    }
    if (ids.has(item.id)) throw new RangeError("sytui settings: item IDs must be unique");
    if (item.submenu !== undefined) {
      throw new RangeError("sytui settings: scalar surface does not accept submenu items");
    }
    ids.add(item.id);
  }
}

function cloneItem(item: SettingItem): SurfaceItem {
  return {
    id: item.id,
    label: item.label,
    ...(item.description === undefined ? {} : { description: item.description }),
    currentValue: item.currentValue,
    values: Object.freeze([...(item.values ?? [])]),
    ...(item.group === undefined ? {} : { group: item.group }),
    ...(item.onChange === undefined ? {} : { onChange: item.onChange }),
  };
}

function selectedIndexFor(items: readonly SettingItem[], itemId: string | undefined): number {
  if (itemId === undefined) return 0;
  const index = items.findIndex((item) => item.id === itemId);
  return index >= 0 ? index : 0;
}

function normalizeWidth(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

function normalizeNonNegative(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.floor(value));
}

function visibleRange(state: SettingsSurfaceState): { startIndex: number; endIndex: number } {
  const itemCount = state.items.length;
  if (itemCount === 0) return { startIndex: 0, endIndex: 0 };
  const window = Math.max(1, Math.min(itemCount, state.maxVisible));
  const startIndex = Math.max(
    0,
    Math.min(state.selectedIndex - Math.floor(window / 2), itemCount - window),
  );
  return { startIndex, endIndex: Math.min(startIndex + window, itemCount) };
}

function buildRows(state: SettingsSurfaceState): readonly SurfaceRow[] {
  const rows: SurfaceRow[] = [];
  const width = state.width;
  if (state.error !== null) {
    rows.push({
      text: truncateToWidth(
        state.theme.hint(`  settings update failed: ${state.error}; press enter to retry`),
        width,
      ),
    });
  }

  if (state.items.length === 0) {
    rows.push({ text: truncateToWidth(state.theme.hint("  no settings available"), width) });
    appendHint(rows, state);
    return rows;
  }

  const range = visibleRange(state);
  const maxLabelWidth = Math.min(
    30,
    Math.max(12, Math.floor(width * 0.48)),
    Math.max(...state.items.map((item) => visibleWidth(item.label))),
  );

  for (let index = range.startIndex; index < range.endIndex; index += 1) {
    const item = state.items[index];
    if (item === undefined) continue;
    const previous = state.items[index - 1];
    if (
      item.group !== undefined &&
      (index === range.startIndex || item.group !== previous?.group)
    ) {
      if (index > range.startIndex && state.groupSpacing > 0) {
        for (let gap = 0; gap < state.groupSpacing; gap += 1) rows.push({ text: "" });
      }
      const renderGroup = state.theme.group ?? state.theme.hint;
      rows.push({ text: truncateToWidth(renderGroup(`  ── ${item.group}`), width) });
    }

    const selected = index === state.selectedIndex;
    const indent = item.group === undefined ? "" : "  ";
    const prefix = indent + (selected ? state.theme.cursor : "  ");
    const label = item.label + " ".repeat(Math.max(0, maxLabelWidth - visibleWidth(item.label)));
    const separator = "  ";
    const usedWidth = visibleWidth(prefix) + maxLabelWidth + visibleWidth(separator);
    const valueWidth = Math.max(1, width - usedWidth - 2);
    const value = truncateToWidth(item.currentValue, valueWidth, "…");
    rows.push({
      itemIndex: index,
      text: truncateToWidth(
        prefix +
          state.theme.label(label, selected) +
          separator +
          state.theme.value(value, selected),
        width,
      ),
    });
  }

  if (range.startIndex > 0 || range.endIndex < state.items.length) {
    rows.push({
      text: state.theme.hint(
        truncateToWidth(`  (${state.selectedIndex + 1}/${state.items.length})`, width - 2, ""),
      ),
    });
  }

  const selectedItem = state.items[state.selectedIndex];
  if (state.showDescription && selectedItem?.description !== undefined) {
    rows.push({ text: "" });
    for (const line of wrapTextWithAnsi(selectedItem.description, Math.max(1, width - 4))) {
      rows.push({ text: state.theme.description(`  ${line}`) });
    }
  }
  appendHint(rows, state);
  return rows;
}

function appendHint(rows: SurfaceRow[], state: SettingsSurfaceState): void {
  if (!state.showHint) return;
  rows.push({ text: "" });
  rows.push({
    text: truncateToWidth(
      state.theme.hint("  ↑↓/wheel move  pgup/pgdn page  enter/space/click change  esc cancel"),
      state.width,
    ),
  });
}

function flattenText(element: UIElement): string[] {
  if (element.kind === "text") {
    const text = element.props.text;
    return typeof text === "string" ? [text] : [];
  }
  return element.children.flatMap(flattenText);
}

function pointerIntentFromInput(
  event: Extract<TuiInputEvent, { readonly type: "pointer" }>,
): PointerIntent {
  if (event.action === "wheel") {
    return { kind: "scroll", column: event.column, row: event.row, delta: event.delta };
  }
  if (event.action === "move") {
    return { kind: "hover", column: event.column, row: event.row };
  }
  return { kind: "activate", column: event.column, row: event.row };
}

function formatSurfaceError(cause: unknown): string {
  const detail =
    cause instanceof Error && cause.message.length > 0 ? cause.message : "unknown failure";
  return detail.replace(/\s+/gu, " ").slice(0, MAX_SURFACE_ERROR_LENGTH);
}
