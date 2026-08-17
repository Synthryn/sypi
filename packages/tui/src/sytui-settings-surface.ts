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
import { extractAnsiCode, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "./utils.ts";

const DEFAULT_VIEWPORT_WIDTH = 80;
const MAX_VIEWPORT_WIDTH = 240;
const MAX_SURFACE_ITEMS = 256;
const MAX_VISIBLE_ITEMS = 64;
const MAX_VALUES_PER_ITEM = 32;
const MAX_ITEM_ID_LENGTH = 128;
const MAX_LABEL_LENGTH = 160;
const MAX_VALUE_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 512;
const MAX_GROUP_LENGTH = 96;
const MAX_GROUP_SPACING = 4;
const MAX_SURFACE_ERROR_LENGTH = 64;
const MAX_THEME_OUTPUT_LENGTH = 1024;

export type SyTuiSettingsSurfaceErrorCode =
  | "invalid-options"
  | "mount-failed"
  | "render-failed"
  | "command-failed"
  | "cancel-failed"
  | "restore-failed";

export type SyTuiSettingsSurfaceRecovery = "preserved" | "disabled";

/** A stable, redacted error exposed by the public SyTUI settings adapter. */
export class SyTuiSettingsSurfaceError extends Error {
  readonly name = "SyTuiSettingsSurfaceError";
  readonly code: SyTuiSettingsSurfaceErrorCode;
  readonly retryable: boolean;
  readonly recovery: SyTuiSettingsSurfaceRecovery;
  readonly remedy: string;

  constructor(
    code: SyTuiSettingsSurfaceErrorCode,
    retryable: boolean,
    recovery: SyTuiSettingsSurfaceRecovery,
    remedy: string,
  ) {
    super(`sytui settings: ${code}`);
    this.code = code;
    this.retryable = retryable;
    this.recovery = recovery;
    this.remedy = remedy;
  }
}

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

interface PreparedTheme {
  readonly label: (text: string, selected: boolean) => string;
  readonly value: (text: string, selected: boolean) => string;
  readonly description: (text: string) => string;
  readonly cursor: string;
  readonly hint: (text: string) => string;
  readonly group?: (text: string) => string;
}

interface PreparedOptions {
  readonly items: readonly SurfaceItem[];
  readonly maxVisible: number;
  readonly theme: PreparedTheme;
  readonly onChange: (id: string, newValue: string) => void;
  readonly onCancel: () => void;
  readonly selectedIndex: number;
  readonly groupSpacing: number;
  readonly showDescription: boolean;
  readonly showHint: boolean;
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
  #lastError: SyTuiSettingsSurfaceError | null = null;

  constructor(options: SyTuiSettingsSurfaceOptions) {
    const prepared = prepareOptions(options);
    try {
      this.#source = new SettingsSurfaceSource(prepared);
      this.#mount = mount(this.#source);
    } catch {
      throw surfaceError("mount-failed", false, "disabled");
    }
  }

  /** Last classified adapter failure; its message is always redacted. */
  get lastError(): SyTuiSettingsSurfaceError | null {
    return this.#lastError;
  }

  render(width: number, context?: RenderContext): string[] {
    if (this.#disposed) return [];
    const viewportWidth = normalizeWidth(width);
    const state = this.#source.state;
    if (state.width !== viewportWidth) this.admit({ ...state, width: viewportWidth });
    if (this.#disposed) return [];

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
    if (!this.#disposed) this.admit(this.#source.state);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#mount.dispose();
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleKey(event.data);
    // Pointer reports are resolved by the TUI's rendered-region authority. A
    // raw pointer event has terminal coordinates and cannot safely bypass it.
  }

  private handleKey(data: string): void {
    if (this.#disposed) return;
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
      this.cancel();
    } else if (state.error !== null) {
      if (this.admit({ ...state, error: null })) this.#lastError = null;
    }
  }

  private handlePointerIntent(index: number, intent: PointerIntent): void {
    if (intent.copyMode) return;
    switch (intent.kind) {
      case "hover":
        this.selectIndex(index);
        return;
      case "activate":
        this.selectIndex(index);
        this.activateSelection();
        return;
      case "dismiss":
        this.cancel();
        return;
      case "scroll":
        this.moveSelection(intent.delta, false);
        return;
      case "drag":
        this.selectIndex(index);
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
    if (this.admit({ ...this.#source.state, selectedIndex, error: null })) {
      this.#lastError = null;
    }
  }

  private activateSelection(): void {
    const state = this.#source.state;
    const item = state.items[state.selectedIndex];
    if (item === undefined || item.values.length === 0) return;

    const currentIndex = item.values.indexOf(item.currentValue);
    const nextValue = item.values[(currentIndex + 1) % item.values.length];
    if (nextValue === undefined) return;

    const items = state.items.map((candidate, index) =>
      index === state.selectedIndex ? { ...candidate, currentValue: nextValue } : candidate,
    );
    const candidate = { ...state, items, error: null };
    // Admit the candidate before the application command. If JSX cannot admit
    // it, no command has run and the previously admitted state remains intact.
    if (!this.admit(candidate)) {
      this.presentFailure(surfaceError("render-failed", true, "preserved"));
      return;
    }

    try {
      if (item.onChange !== undefined) item.onChange(nextValue);
      else this.#source.onChange(item.id, nextValue);
      this.#lastError = null;
    } catch {
      if (!this.restoreAfterCommandFailure(state)) return;
      this.presentFailure(surfaceError("command-failed", true, "preserved"));
    }
  }

  private cancel(): void {
    try {
      this.#source.onCancel();
    } catch {
      this.presentFailure(surfaceError("cancel-failed", true, "preserved"));
    }
  }

  private pageSize(): number {
    const range = visibleRange(this.#source.state);
    return Math.max(1, range.endIndex - range.startIndex);
  }

  /** Admit a complete state or restore the prior JSX revision before returning. */
  private admit(candidate: SettingsSurfaceState): boolean {
    if (this.#disposed) return false;
    const previous = this.#source.state;
    this.#source.setState(candidate);
    if (this.#mount.refresh().ok) return true;
    this.#source.setState(previous);
    if (this.#mount.refresh().ok) {
      this.#lastError = surfaceError("render-failed", true, "preserved");
      return false;
    }
    this.failClosed(surfaceError("restore-failed", false, "disabled"));
    return false;
  }

  /** Restore application-visible state after a command rejection or stop safely. */
  private restoreAfterCommandFailure(previous: SettingsSurfaceState): boolean {
    const candidate = this.#source.state;
    this.#source.setState(previous);
    if (this.#mount.refresh().ok) return true;
    this.#source.setState(candidate);
    this.#mount.refresh();
    this.failClosed(surfaceError("restore-failed", false, "disabled"));
    return false;
  }

  private presentFailure(error: SyTuiSettingsSurfaceError): void {
    if (this.#disposed) return;
    const state = this.#source.state;
    if (this.admit({ ...state, error: error.code })) this.#lastError = error;
    else if (!this.#disposed) this.#lastError = error;
  }

  private failClosed(error: SyTuiSettingsSurfaceError): void {
    this.#lastError = error;
    this.#disposed = true;
    this.#mount.dispose();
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
  readonly error: SyTuiSettingsSurfaceErrorCode | null;
  readonly theme: PreparedTheme;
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

  constructor(options: PreparedOptions) {
    this.onChange = options.onChange;
    this.onCancel = options.onCancel;
    this.#state = {
      items: options.items,
      selectedIndex: options.selectedIndex,
      width: DEFAULT_VIEWPORT_WIDTH,
      error: null,
      theme: options.theme,
      maxVisible: options.maxVisible,
      groupSpacing: options.groupSpacing,
      showDescription: options.showDescription,
      showHint: options.showHint,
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

function prepareOptions(options: SyTuiSettingsSurfaceOptions): PreparedOptions {
  try {
    if (!isRecord(options)) throw surfaceError("invalid-options", false, "preserved");
    if (!Array.isArray(options.items) || options.items.length > MAX_SURFACE_ITEMS) {
      throw surfaceError("invalid-options", false, "preserved");
    }
    if (
      !Number.isSafeInteger(options.maxVisible) ||
      options.maxVisible < 1 ||
      options.maxVisible > MAX_VISIBLE_ITEMS
    ) {
      throw surfaceError("invalid-options", false, "preserved");
    }
    if (typeof options.onChange !== "function" || typeof options.onCancel !== "function") {
      throw surfaceError("invalid-options", false, "preserved");
    }
    const theme = prepareTheme(options.theme);
    const display = prepareDisplay(options.display);
    const items = Object.freeze(options.items.map(prepareItem));
    const initialItemId =
      options.initialItemId === undefined
        ? undefined
        : boundedText(options.initialItemId, MAX_ITEM_ID_LENGTH);
    const selectedIndex = selectedIndexFor(items, initialItemId);
    return Object.freeze({
      items,
      maxVisible: options.maxVisible,
      theme,
      onChange: options.onChange,
      onCancel: options.onCancel,
      selectedIndex,
      ...display,
    });
  } catch (cause: unknown) {
    if (cause instanceof SyTuiSettingsSurfaceError) throw cause;
    throw surfaceError("invalid-options", false, "preserved");
  }
}

function prepareTheme(theme: SettingsListTheme): PreparedTheme {
  if (!isRecord(theme)) throw surfaceError("invalid-options", false, "preserved");
  if (
    typeof theme.label !== "function" ||
    typeof theme.value !== "function" ||
    typeof theme.description !== "function" ||
    typeof theme.hint !== "function" ||
    typeof theme.cursor !== "string" ||
    (theme.group !== undefined && typeof theme.group !== "function")
  ) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  return Object.freeze({
    label: theme.label,
    value: theme.value,
    description: theme.description,
    hint: theme.hint,
    cursor: themeCursor(theme.cursor),
    ...(theme.group === undefined ? {} : { group: theme.group }),
  });
}

function prepareDisplay(
  display: SyTuiSettingsSurfaceOptions["display"],
): Pick<PreparedOptions, "groupSpacing" | "showDescription" | "showHint"> {
  if (display === undefined) {
    return { groupSpacing: 0, showDescription: true, showHint: true };
  }
  if (!isRecord(display)) throw surfaceError("invalid-options", false, "preserved");
  const groupSpacing = display.groupSpacing ?? 0;
  const showDescription = display.showDescription ?? true;
  const showHint = display.showHint ?? true;
  if (
    !Number.isSafeInteger(groupSpacing) ||
    groupSpacing < 0 ||
    groupSpacing > MAX_GROUP_SPACING ||
    typeof showDescription !== "boolean" ||
    typeof showHint !== "boolean"
  ) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  return { groupSpacing, showDescription, showHint };
}

function prepareItem(item: SettingItem): SurfaceItem {
  if (!isRecord(item)) throw surfaceError("invalid-options", false, "preserved");
  if (item.submenu !== undefined) throw surfaceError("invalid-options", false, "preserved");
  if (item.onChange !== undefined && typeof item.onChange !== "function") {
    throw surfaceError("invalid-options", false, "preserved");
  }
  const values = item.values ?? [];
  if (!Array.isArray(values) || values.length > MAX_VALUES_PER_ITEM) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  return Object.freeze({
    id: boundedText(item.id, MAX_ITEM_ID_LENGTH, true),
    label: boundedText(item.label, MAX_LABEL_LENGTH),
    currentValue: boundedText(item.currentValue, MAX_VALUE_LENGTH),
    values: Object.freeze(values.map((value) => boundedText(value, MAX_VALUE_LENGTH))),
    ...(item.description === undefined
      ? {}
      : { description: boundedText(item.description, MAX_DESCRIPTION_LENGTH) }),
    ...(item.group === undefined ? {} : { group: boundedText(item.group, MAX_GROUP_LENGTH) }),
    ...(item.onChange === undefined ? {} : { onChange: item.onChange }),
  });
}

function boundedText(value: unknown, limit: number, requireContent = false): string {
  if (typeof value !== "string" || value.length > limit || (requireContent && value.length === 0)) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  if (sanitizeDisplayText(value) !== value)
    throw surfaceError("invalid-options", false, "preserved");
  return value;
}

function themeCursor(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_LABEL_LENGTH) {
    throw surfaceError("invalid-options", false, "preserved");
  }
  return sanitizeDisplayText(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function selectedIndexFor(items: readonly SurfaceItem[], itemId: string | undefined): number {
  if (itemId === undefined) return 0;
  const index = items.findIndex((item) => item.id === itemId);
  return index >= 0 ? index : 0;
}

function normalizeWidth(width: number): number {
  if (!Number.isFinite(width)) return 1;
  return Math.max(1, Math.min(MAX_VIEWPORT_WIDTH, Math.floor(width)));
}

function visibleRange(state: SettingsSurfaceState): { startIndex: number; endIndex: number } {
  const itemCount = state.items.length;
  if (itemCount === 0) return { startIndex: 0, endIndex: 0 };
  const itemWindow = Math.max(1, Math.min(itemCount, state.maxVisible));
  let startIndex = Math.max(
    0,
    Math.min(state.selectedIndex - Math.floor(itemWindow / 2), itemCount - itemWindow),
  );
  let endIndex = Math.min(startIndex + itemWindow, itemCount);
  while (
    renderedRows(state, startIndex, endIndex) > state.maxVisible &&
    endIndex - startIndex > 1
  ) {
    const before = state.selectedIndex - startIndex;
    const after = endIndex - 1 - state.selectedIndex;
    if (after >= before) endIndex -= 1;
    else startIndex += 1;
  }
  return { startIndex, endIndex };
}

function renderedRows(state: SettingsSurfaceState, startIndex: number, endIndex: number): number {
  let rows = endIndex - startIndex;
  for (let index = startIndex; index < endIndex; index += 1) {
    const item = state.items[index];
    const previous = state.items[index - 1];
    if (item?.group !== undefined && (index === startIndex || item.group !== previous?.group)) {
      rows += 1 + (index === startIndex ? 0 : state.groupSpacing);
    }
  }
  if (startIndex > 0 || endIndex < state.items.length) rows += 1;
  return rows;
}

function buildRows(state: SettingsSurfaceState): readonly SurfaceRow[] {
  const rows: SurfaceRow[] = [];
  const width = state.width;
  if (state.error !== null) {
    rows.push({
      text: themed(
        state.theme.hint,
        `  settings update failed: ${formatSurfaceError(state.error)}; press enter to retry`,
      ),
    });
  }

  if (state.items.length === 0) {
    rows.push({ text: themed(state.theme.hint, "  no settings available") });
    return truncateRows(rows, width);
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
      rows.push({ text: themed(state.theme.group ?? state.theme.hint, `  ── ${item.group}`) });
    }

    const selected = index === state.selectedIndex;
    const indent = item.group === undefined ? "" : "  ";
    const prefix = indent + (selected ? safeCursor(state.theme.cursor) : "  ");
    const label = item.label + " ".repeat(Math.max(0, maxLabelWidth - visibleWidth(item.label)));
    const separator = "  ";
    const usedWidth = visibleWidth(prefix) + maxLabelWidth + visibleWidth(separator);
    const valueWidth = Math.max(1, width - usedWidth - 2);
    const value = truncateToWidth(item.currentValue, valueWidth, "…");
    rows.push({
      itemIndex: index,
      text:
        prefix +
        themed(state.theme.label, label, selected) +
        separator +
        themed(state.theme.value, value, selected),
    });
  }

  if (range.startIndex > 0 || range.endIndex < state.items.length) {
    rows.push({
      text: themed(
        state.theme.hint,
        truncateToWidth(`  (${state.selectedIndex + 1}/${state.items.length})`, width - 2, ""),
      ),
    });
  }

  const selectedItem = state.items[state.selectedIndex];
  if (state.showDescription && selectedItem?.description) {
    rows.push({ text: "" });
    for (const line of wrapTextWithAnsi(selectedItem.description, Math.max(1, width - 4))) {
      rows.push({ text: themed(state.theme.description, `  ${line}`) });
    }
  }
  if (state.showHint) {
    rows.push({ text: "" });
    rows.push({
      text: themed(
        state.theme.hint,
        "  ↑↓/wheel move  pgup/pgdn page  enter/space/click change  esc cancel",
      ),
    });
  }
  return truncateRows(rows, width);
}

function truncateRows(rows: readonly SurfaceRow[], width: number): readonly SurfaceRow[] {
  return rows.map((row) => ({
    ...row,
    text: truncateToWidth(sanitizeDisplayText(row.text), width),
  }));
}

function themed(
  decorate: (text: string, selected: boolean) => string,
  text: string,
  selected = false,
): string {
  try {
    const result = decorate(text, selected);
    return typeof result === "string" && result.length <= MAX_THEME_OUTPUT_LENGTH
      ? sanitizeDisplayText(result)
      : text;
  } catch {
    return text;
  }
}

function safeCursor(cursor: string): string {
  return sanitizeDisplayText(cursor);
}

function flattenText(element: UIElement): string[] {
  if (element.kind === "text") {
    const text = element.props.text;
    return typeof text === "string" ? [sanitizeDisplayText(text)] : [];
  }
  return element.children.flatMap(flattenText);
}

function sanitizeDisplayText(value: string): string {
  let result = "";
  for (let index = 0; index < value.length;) {
    const ansi = extractAnsiCode(value, index);
    if (ansi !== null) {
      index += ansi.length;
      continue;
    }
    const codePoint = value.codePointAt(index);
    if (codePoint === undefined) break;
    const character = String.fromCodePoint(codePoint);
    index += character.length;
    if (
      codePoint < 0x20 ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      codePoint === 0x61c ||
      codePoint === 0x200e ||
      codePoint === 0x200f ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069)
    ) {
      continue;
    }
    result += character;
  }
  return result;
}

function formatSurfaceError(code: SyTuiSettingsSurfaceErrorCode): string {
  return code.slice(0, MAX_SURFACE_ERROR_LENGTH);
}

function surfaceError(
  code: SyTuiSettingsSurfaceErrorCode,
  retryable: boolean,
  recovery: SyTuiSettingsSurfaceRecovery,
): SyTuiSettingsSurfaceError {
  return new SyTuiSettingsSurfaceError(
    code,
    retryable,
    recovery,
    recovery === "disabled"
      ? "create a new settings surface"
      : "retry the requested settings action",
  );
}
