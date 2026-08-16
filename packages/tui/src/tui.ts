/**
 * Minimal TUI implementation with differential rendering
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import { type CancelClaim, type CancelGesture, CancelResolver } from "./cancel-resolver.ts";
import {
  acceptsPointer,
  decodePointerInput,
  InputAuthority,
  type InputDispatchResult,
  type PointerPolicy,
  type TuiInputLayer,
  type TuiPointerInputEvent,
} from "./input-authority.ts";
import { getKeybindings } from "./keybindings.ts";
import { matchesKey } from "./keys.ts";
import type {
  PointerIntent,
  RenderContext,
  RenderedBounds,
  RenderedRegion,
} from "./pointer-regions.ts";
import type { Terminal } from "./terminal.ts";
import {
  isOsc11BackgroundColorResponse,
  parseOsc11BackgroundColor,
  parseTerminalColorSchemeReport,
  type RgbColor,
  type TerminalColorScheme,
} from "./terminal-colors.ts";
import {
  deleteKittyImage,
  getCapabilities,
  isImageLine,
  setCellDimensions,
} from "./terminal-image.ts";
import {
  extractAnsiCode,
  extractSegments,
  normalizeTerminalOutput,
  sliceByColumn,
  sliceWithWidth,
  truncateToWidth,
  visibleWidth,
} from "./utils.ts";
import {
  concatVirtualizedLines,
  virtualizedLinesFromArray,
  type VirtualizedLines,
} from "./virtualized-lines.ts";

const KITTY_SEQUENCE_PREFIX = "\x1b_G";
const DEBUG_LOG_MAX_BYTES = 512 * 1024;

function cappedLogContent(content: string): string {
  const bytes = Buffer.from(content, "utf8");
  if (bytes.byteLength <= DEBUG_LOG_MAX_BYTES) return content;
  return bytes.subarray(bytes.byteLength - DEBUG_LOG_MAX_BYTES).toString("utf8");
}

function readCappedLogTail(filePath: string): string {
  if (!fs.existsSync(filePath)) return "";
  const size = fs.statSync(filePath).size;
  const length = Math.min(size, DEBUG_LOG_MAX_BYTES);
  const offset = Math.max(0, size - length);
  const descriptor = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = fs.readSync(descriptor, buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    fs.closeSync(descriptor);
  }
}

function writeCappedLog(filePath: string, content: string, append: boolean): void {
  const previous = append ? readCappedLogTail(filePath) : "";
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, cappedLogContent(`${previous}${content}`), "utf8");
}

// Regex literals built at runtime: control-character escapes like \x1b in a
// regex literal trip eslint's no-control-regex, so the ESC byte comes from a
// string constant instead.
const ESC = "\u{1b}";
const CELL_SIZE_RESPONSE_PATTERN = new RegExp(`^${ESC}\\[6;(\\d+);(\\d+)t$`);

function resetSgrBackground(ansiCode: string): string {
  if (!ansiCode.startsWith(`${ESC}[`) || !ansiCode.endsWith("m")) return ansiCode;
  const parameters = ansiCode.slice(2, -1);
  if (!/^[\d:;]*$/u.test(parameters)) return ansiCode;

  const parts = parameters.split(";");
  const rewritten: string[] = [];
  let changed = false;
  for (let index = 0; index < parts.length;) {
    const part = parts[index] ?? "";
    const code = Number.parseInt(part, 10);
    if (part.startsWith("48:")) {
      rewritten.push("49");
      changed = true;
      index += 1;
      continue;
    }
    if (code === 48) {
      rewritten.push("49");
      changed = true;
      if (parts[index + 1] === "5" && parts[index + 2] !== undefined) {
        index += 3;
      } else if (parts[index + 1] === "2" && parts[index + 4] !== undefined) {
        index += 5;
      } else {
        index += 1;
      }
      continue;
    }
    if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
      rewritten.push("49");
      changed = true;
      index += 1;
      continue;
    }
    rewritten.push(part);
    index += 1;
  }
  return changed ? `${ESC}[${rewritten.join(";")}m` : ansiCode;
}

function resetLineBackground(line: string): string {
  // Row-specific surfaces become horizontal bands beside a spliced modal unless
  // its backdrop returns them to the terminal-owned background first.
  let result = "";
  for (let index = 0; index < line.length;) {
    const ansi = extractAnsiCode(line, index);
    if (ansi !== null) {
      result += resetSgrBackground(ansi.code);
      index += ansi.length;
      continue;
    }
    result += line[index] ?? "";
    index += 1;
  }
  return result;
}

function dimLine(line: string): string {
  if (line.length === 0) return line;
  const backdrop = resetLineBackground(line);
  const dim = `${ESC}[2m`;
  const reset = `${ESC}[0m`;
  const normalIntensity = `${ESC}[22m`;
  let lastContentEnd = 0;
  for (let index = 0; index < backdrop.length;) {
    const ansi = extractAnsiCode(backdrop, index);
    if (ansi !== null) {
      index += ansi.length;
      continue;
    }
    const character = backdrop[index];
    index += character?.length ?? 1;
    if (character !== " " && character !== "\t") lastContentEnd = index;
  }
  if (lastContentEnd === 0) return backdrop;
  const content = backdrop.slice(0, lastContentEnd).replaceAll(reset, `${reset}${dim}`);
  return `${dim}${content}${normalIntensity}${backdrop.slice(lastContentEnd)}`;
}

interface KittyImageHeader {
  ids: number[];
  rows: number;
}

function parseKittyImageHeader(line: string): KittyImageHeader | undefined {
  const sequenceStart = line.indexOf(KITTY_SEQUENCE_PREFIX);
  if (sequenceStart === -1) return undefined;

  const paramsStart = sequenceStart + KITTY_SEQUENCE_PREFIX.length;
  const paramsEnd = line.indexOf(";", paramsStart);
  if (paramsEnd === -1) return undefined;

  const ids: number[] = [];
  let rows = 1;
  const params = line.slice(paramsStart, paramsEnd);
  for (const param of params.split(",")) {
    const [key, value] = param.split("=", 2);
    if (value === undefined) continue;
    const numberValue = Number(value);
    if (!Number.isInteger(numberValue) || numberValue <= 0 || numberValue > 0xffffffff) continue;
    if (key === "i") {
      ids.push(numberValue);
    } else if (key === "r") {
      rows = numberValue;
    }
  }
  return { ids, rows };
}

function extractKittyImageIds(line: string): number[] {
  return parseKittyImageHeader(line)?.ids ?? [];
}

function extractKittyImageRows(line: string): number {
  return parseKittyImageHeader(line)?.rows ?? 1;
}

/**
 * Component interface - all components must implement this
 */
export interface Component {
  /**
   * Render the component to lines for the given viewport width
   * @param width - Current viewport width
   * @returns Array of strings, each representing a line
   */
  render(width: number, context?: RenderContext): string[];

  /** Optional viewport-aware rendering for application shells. */
  renderViewport?(width: number, rows: number, context?: RenderContext): string[];

  /** Optional cheap row count used by virtualized viewport renderers. */
  getContentRows?(width: number): number;

  /** Optional random-access lines used to avoid materializing large components. */
  getContentLines?(width: number): VirtualizedLines;

  /**
   * Optional handler for keyboard input when component has focus
   */
  handleInput?(data: string): void;

  /** Active semantic cancellation owned by this focused component. */
  readonly cancelClaim?: CancelClaim | undefined;

  /** Typed keyboard and pointer adapter used when this component owns focus. */
  readonly inputLayer?: TuiInputLayer | undefined;

  /** Pointer mode needed while this component owns focus without an input layer. */
  readonly pointerPolicy?: PointerPolicy | undefined;

  /**
   * If true, component receives key release events (Kitty protocol).
   * Default is false - release events are filtered out.
   */
  wantsKeyRelease?: boolean | undefined;

  /**
   * Invalidate any cached rendering state.
   * Called when theme changes or when component needs to re-render from scratch.
   */
  invalidate(): void;

  /** Permanently release timers, subscriptions, and other owned resources. */
  dispose?(): void;
}

type InputListenerResult = { consume?: boolean; data?: string } | undefined;
type InputListener = (data: string) => InputListenerResult;
type PendingOsc11BackgroundQuery = {
  timer: ReturnType<typeof setTimeout> | undefined;
  settle(rgb: RgbColor | undefined): void;
};

type TuiLifecycle = "paused" | "running" | "disposed";

export interface TuiPerformanceSnapshot {
  readonly renderCount: number;
  readonly totalRenderMs: number;
  readonly maxRenderMs: number;
  readonly slowRenderCount: number;
  readonly fullRedraws: number;
}

interface TuiPerformanceState {
  enabled: boolean;
  fullRedraws: number;
  renderCount: number;
  totalRenderMs: number;
  maxRenderMs: number;
  slowRenderCount: number;
}

interface PublishedPointerRegion {
  readonly owner: Component;
  readonly id: string;
  readonly captureKey: string;
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
  readonly wheelOnly?: boolean;
  readonly clickOnly?: boolean;
  readonly supportsDrag?: boolean;
  readonly textSelectionSurface?: boolean;
  readonly activateOnRelease?: boolean;
  readonly handlePointer: (intent: PointerIntent) => void;
}

interface PointerDragCapture {
  readonly owner: Component | null;
  readonly region: PublishedPointerRegion;
}

interface PointerClickCapture {
  readonly owner: Component | null;
  readonly region: PublishedPointerRegion;
}

interface PointerOutsideClickCapture {
  readonly owner: Component | null;
  readonly overlay: OverlayStackEntry;
}

interface PointerCoverage {
  readonly owner: Component;
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

interface PointerOverlayBounds {
  readonly owner: Component;
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

/** Internal pointer leases for rendered fallbacks the terminal cannot express directly. */
type EffectivePointerPolicy = PointerPolicy | "copy" | "wheel-only" | "wheel-click" | "wheel-drag";

function acceptsEffectivePointer(
  policy: EffectivePointerPolicy,
  event: TuiPointerInputEvent,
): boolean {
  if (policy === "copy") {
    if (event.action === "wheel") return acceptsPointer("click-only", event);
    if (event.action === "move") return event.button === 0 && acceptsPointer("full", event);
    return (
      acceptsPointer("click-only", event) &&
      (event.action === "press" || event.action === "release") &&
      event.button === 0
    );
  }
  if (policy === "wheel-only") {
    return event.action === "wheel" && acceptsPointer("click-only", event);
  }
  if (policy === "wheel-click") {
    return (
      acceptsPointer("click-only", event) &&
      (event.action === "wheel" ||
        ((event.action === "press" || event.action === "release") && event.button === 0))
    );
  }
  if (policy === "wheel-drag") {
    return (
      acceptsPointer("click-only", event) &&
      (event.action === "wheel" ||
        ((event.action === "press" || event.action === "release") && event.button === 0))
    );
  }
  return acceptsPointer(policy, event);
}

/** Collects one frame's regions while components render, before screen placement. */
class RegionCollector {
  private readonly regions: PublishedPointerRegion[] = [];
  private readonly bounds = new Map<object, RenderedBounds & { row: number; column: number }>();
  private shiftCount = 0;
  private shiftDelta = 0;

  /** Offset every region collected so far; later appends (overlays) stay put. */
  shiftRows(delta: number): void {
    if (delta === 0) return;
    this.shiftDelta = delta;
    this.shiftCount = this.regions.length;
  }

  context(owner: Component, row = 0, column = 0): RenderContext {
    return {
      publish: (region) => this.publish(owner, row, column, region),
      offset: (rows, columns = 0) => this.context(owner, row + rows, column + columns),
      setBounds: (bounds, anchor = owner) => this.setBounds(anchor, row, column, bounds),
    };
  }

  getBounds(owner: Component): (RenderedBounds & { row: number; column: number }) | undefined {
    return this.bounds.get(owner);
  }

  append(other: readonly PublishedPointerRegion[], rowOffset = 0, columnOffset = 0): void {
    if (!Number.isSafeInteger(rowOffset) || !Number.isSafeInteger(columnOffset)) return;
    for (const region of other) {
      const row = region.row + rowOffset;
      const column = region.column + columnOffset;
      if (!Number.isSafeInteger(row) || !Number.isSafeInteger(column)) continue;
      this.regions.push({
        ...region,
        row,
        column,
      });
    }
  }

  snapshot(): readonly PublishedPointerRegion[] {
    if (this.shiftDelta === 0) return this.regions;
    return this.regions.map((region, index) =>
      index < this.shiftCount ? { ...region, row: region.row + this.shiftDelta } : region,
    );
  }

  private publish(
    owner: Component,
    rowOffset: number,
    columnOffset: number,
    region: RenderedRegion,
  ): void {
    if (
      !Number.isSafeInteger(rowOffset) ||
      !Number.isSafeInteger(columnOffset) ||
      !Number.isSafeInteger(region.row) ||
      !Number.isSafeInteger(region.column) ||
      !Number.isSafeInteger(region.width) ||
      !Number.isSafeInteger(region.height) ||
      region.row < 0 ||
      region.column < 0 ||
      region.width <= 0 ||
      region.height <= 0
    ) {
      return;
    }
    this.regions.push({
      owner,
      id: region.id,
      captureKey: region.captureKey ?? region.id,
      row: rowOffset + region.row,
      column: columnOffset + region.column,
      width: region.width,
      height: region.height,
      wheelOnly: region.wheelOnly === true,
      clickOnly: region.clickOnly === true,
      supportsDrag: region.supportsDrag === true,
      textSelectionSurface: region.textSelectionSurface === true,
      activateOnRelease:
        region.activateOnRelease ?? (region.clickOnly === true && region.supportsDrag !== true),
      handlePointer: (intent) => region.handlePointer(intent),
    });
  }

  private setBounds(
    owner: object,
    rowOffset: number,
    columnOffset: number,
    bounds: RenderedBounds,
  ): void {
    if (
      !Number.isSafeInteger(rowOffset) ||
      !Number.isSafeInteger(columnOffset) ||
      !Number.isSafeInteger(bounds.width) ||
      !Number.isSafeInteger(bounds.height) ||
      rowOffset < 0 ||
      columnOffset < 0 ||
      bounds.width < 0 ||
      bounds.height < 0
    ) {
      return;
    }
    this.bounds.set(owner, {
      row: rowOffset,
      column: columnOffset,
      width: bounds.width,
      height: bounds.height,
    });
  }
}

export const POINTER_TRACKING_OFF = "\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l";
export const POINTER_TRACKING_CLICK = "\x1b[?1003l\x1b[?1002l\x1b[?1000h\x1b[?1006h";
export const POINTER_TRACKING_FULL = "\x1b[?1000l\x1b[?1002l\x1b[?1003h\x1b[?1006h";
// Button-event tracking (1002h): press, release, and motion only while a
// button is held. This is the minimal lease a drag-to-select surface needs;
// full any-motion (1003h) would also report unbuttoned hover.
export const POINTER_TRACKING_DRAG = "\x1b[?1003l\x1b[?1000l\x1b[?1002h\x1b[?1006h";

/** Reverse video, so the selection-mode banner reads as chrome on any theme. */
const SELECTION_BANNER_STYLE = "\x1b[7m";
const SELECTION_BANNER_RESET = "\x1b[27m";

/** Ordinary typed text, as opposed to a control byte or an escape sequence. */
function isPrintableInput(data: string): boolean {
  const first = data.codePointAt(0);
  return first !== undefined && first >= 0x20 && first !== 0x7f;
}

/** Banner shown while application copy mode owns the mouse. */
function renderTextSelectionBanner(width: number, exitKey: string): string {
  const columns = Math.max(1, Math.floor(width));
  const shortest = ` copy · ${exitKey}/esc `;
  const variants = [
    ` copy mode on · scroll chat · drag to select · ${exitKey} or esc to exit `,
    ` copy mode on · scroll or drag to select · ${exitKey}/esc exit `,
    ` copy mode on · scroll · ${exitKey}/esc exit `,
    shortest,
  ];
  const text = variants.find((variant) => visibleWidth(variant) <= columns) ?? shortest;
  const clipped = truncateToWidth(text, columns, "");
  const padded = clipped + " ".repeat(Math.max(0, columns - visibleWidth(clipped)));
  return `${SELECTION_BANNER_STYLE}${padded}${SELECTION_BANNER_RESET}`;
}

/** Footer shown by fullscreen detail surfaces that can return to the chat. */
function renderOverlayBackHint(width: number): string {
  const columns = Math.max(1, Math.floor(width));
  const text = truncateToWidth(" esc back ", columns, "");
  const padded = text + " ".repeat(Math.max(0, columns - visibleWidth(text)));
  return `${SELECTION_BANNER_STYLE}${padded}${SELECTION_BANNER_RESET}`;
}

/** Raised when a permanently disposed TUI is started again. */
export class TuiDisposedError extends Error {
  constructor() {
    super("cannot start a disposed TUI; create a new TUI instance");
    this.name = "TuiDisposedError";
  }
}

function collectFailure(failures: unknown[], error: unknown): void {
  if (error instanceof AggregateError) {
    for (const nested of error.errors) collectFailure(failures, nested);
    return;
  }
  failures.push(error);
}

function disposeComponent(component: Component): void {
  component.dispose?.();
}

function disposeComponents(
  components: readonly Component[],
  disposed: Set<Component>,
  failures: unknown[],
): void {
  for (const component of components) {
    if (disposed.has(component)) continue;
    disposed.add(component);
    if (component instanceof Container) {
      const children = component.children;
      component.children = [];
      disposeComponents(children, disposed, failures);
    }
    try {
      disposeComponent(component);
    } catch (error: unknown) {
      collectFailure(failures, error);
    }
  }
}

function reportLifecycleFailures(failures: unknown[], message: string): void {
  if (failures.length > 0) throw new AggregateError(failures, message);
}

/**
 * Interface for components that can receive focus and display a hardware cursor.
 * When focused, the component should emit CURSOR_MARKER at the cursor position
 * in its render output. TUI will find this marker and position the hardware
 * cursor there for proper IME candidate window positioning.
 */
export interface Focusable {
  /** Set by TUI when focus changes. Component should emit CURSOR_MARKER when true. */
  focused: boolean;
}

/** Type guard to check if a component implements Focusable */
export function isFocusable(component: Component | null): component is Component & Focusable {
  return component !== null && "focused" in component;
}

/**
 * Cursor position marker - APC (Application Program Command) sequence.
 * This is a zero-width escape sequence that terminals ignore.
 * Components emit this at the cursor position when focused.
 * TUI finds and strips this marker, then positions the hardware cursor there.
 */
export const CURSOR_MARKER = "\x1b_pi:c\x07";

export { visibleWidth };

/**
 * Anchor position for overlays
 */
export type OverlayAnchor =
  | "center"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right"
  | "top-center"
  | "bottom-center"
  | "left-center"
  | "right-center";

/**
 * Margin configuration for overlays
 */
export interface OverlayMargin {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

/** Value that can be absolute (number) or percentage (string like "50%") */
export type SizeValue = number | `${number}%`;

/** Parse a SizeValue into absolute value given a reference size */
function parseSizeValue(value: SizeValue | undefined, referenceSize: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") return value;
  // Parse percentage string like "50%"
  const match = value.match(/^(\d+(?:\.\d+)?)%$/);
  if (match) {
    return Math.floor((referenceSize * parseFloat(match[1])) / 100);
  }
  return undefined;
}

function isTermuxSession(): boolean {
  return Boolean(process.env.TERMUX_VERSION);
}

/**
 * Options for overlay positioning and sizing.
 * Values can be absolute numbers or percentage strings (e.g., "50%").
 */
export interface OverlayOptions {
  /** Borrow alternate terminal buffer while this temporary destination is visible. */
  fullscreen?: boolean;
  /** Let Escape return to the overlay's pre-focus surface after custom cancellation runs. */
  dismissOnEscape?: boolean;
  // === Sizing ===
  /** Width in columns, or percentage of terminal width (e.g., "50%") */
  width?: SizeValue;
  /** Minimum width in columns */
  minWidth?: number;
  /** Maximum height in rows, or percentage of terminal height (e.g., "50%") */
  maxHeight?: SizeValue;
  /** Minimum height required for the overlay to render. */
  minHeight?: number;

  // === Positioning - anchor-based ===
  /** Anchor point for positioning (default: 'center') */
  anchor?: OverlayAnchor;
  /** Horizontal offset from anchor position (positive = right) */
  offsetX?: number;
  /** Vertical offset from anchor position (positive = down) */
  offsetY?: number;
  /** Keep this overlay above the component's rendered boundary. */
  anchorComponent?: Component;
  /** Rows to leave between an anchored overlay and its component. */
  anchorGap?: number;

  // === Positioning - percentage or absolute ===
  /** Row position: absolute number, or percentage (e.g., "25%" = 25% from top) */
  row?: SizeValue;
  /** Column position: absolute number, or percentage (e.g., "50%" = centered horizontally) */
  col?: SizeValue;

  // === Margin from terminal edges ===
  /** Margin from terminal edges. Number applies to all sides. */
  margin?: OverlayMargin | number;

  // === Visibility ===
  /**
   * Control overlay visibility based on terminal dimensions.
   * If provided, overlay is only rendered when this returns true.
   * Called each render cycle with current terminal dimensions.
   */
  visible?: (termWidth: number, termHeight: number) => boolean;
  /** If true, don't capture keyboard focus when shown */
  nonCapturing?: boolean;
  /** Dim the application frame while this modal is visible. */
  dimBackground?: boolean;
  /** Terminal pointer mode for this overlay; centered overlays default to click-only. */
  pointerPolicy?: PointerPolicy;
  /** Components allowed to receive semantic cancellation on this overlay's behalf. */
  focusDescendants?: readonly Component[];
}

/** Options for {@link OverlayHandle.unfocus}. */
export interface OverlayUnfocusOptions {
  /** Explicit target to focus after releasing this overlay. */
  target: Component | null;
}

/**
 * Handle returned by showOverlay for controlling the overlay
 */
export interface OverlayHandle {
  /** Permanently remove the overlay (cannot be shown again) */
  hide(): void;
  /** Temporarily hide or show the overlay */
  setHidden(hidden: boolean): void;
  /** Check if overlay is temporarily hidden */
  isHidden(): boolean;
  /** Focus this overlay and bring it to the visual front */
  focus(): void;
  /** Release focus to the next visible capturing overlay or previous target, or to an explicit target when provided */
  unfocus(options?: OverlayUnfocusOptions): void;
  /** Check if this overlay currently has focus */
  isFocused(): boolean;
}

type OverlayStackEntry = {
  component: Component;
  options?: OverlayOptions;
  preFocus: Component | null;
  hidden: boolean;
  focusOrder: number;
};

type OverlayBlockedFocusResume =
  | { status: "restore-overlay" }
  | { status: "focus-target"; target: Component | null };
type EligibleOverlayFocusRestoreState = { status: "eligible"; overlay: OverlayStackEntry };
type BlockedOverlayFocusRestoreState = {
  status: "blocked";
  overlay: OverlayStackEntry;
  blockedBy: Component;
  resume: OverlayBlockedFocusResume;
};
type ActiveOverlayFocusRestoreState =
  | EligibleOverlayFocusRestoreState
  | BlockedOverlayFocusRestoreState;
type OverlayFocusRestoreState = { status: "inactive" } | ActiveOverlayFocusRestoreState;
type OverlayFocusRestorePolicy = "clear" | "preserve";

/**
 * Container - a component that contains other components
 */
export class Container implements Component {
  children: Component[] = [];

  addChild(component: Component): void {
    this.children.push(component);
  }

  removeChild(component: Component): void {
    const index = this.children.indexOf(component);
    if (index !== -1) {
      this.children.splice(index, 1);
    }
  }

  clear(): void {
    this.children = [];
  }

  /** Permanently dispose every mounted child. Use clear() for reusable detach. */
  disposeChildren(): void {
    const children = this.children;
    this.children = [];
    const failures: unknown[] = [];
    disposeComponents(children, new Set<Component>(), failures);
    reportLifecycleFailures(failures, "one or more TUI children failed to dispose");
  }

  invalidate(): void {
    for (const child of this.children) {
      child.invalidate?.();
    }
  }

  /** Build a lazy concatenation of child lines for transcript virtualization. */
  getContentLines(width: number): VirtualizedLines {
    if (this.render !== Container.prototype.render) {
      return virtualizedLinesFromArray(this.render(width));
    }
    return this.getChildContentLines(width);
  }

  protected getChildContentLines(width: number): VirtualizedLines {
    const sources = this.children.map(
      (child) => child.getContentLines?.(width) ?? virtualizedLinesFromArray(child.render(width)),
    );
    return concatVirtualizedLines(sources);
  }

  render(width: number, context?: RenderContext): string[] {
    const lines: string[] = [];
    for (const child of this.children) {
      const childLines = child.render(width, context?.offset(lines.length));
      for (const line of childLines) {
        lines.push(line);
      }
    }
    return lines;
  }
}

/**
 * TUI - Main class for managing terminal UI with differential rendering
 */
export class TUI extends Container {
  public terminal: Terminal;
  private previousLines: string[] = [];
  private previousKittyImageIds = new Set<number>();
  private previousWidth = 0;
  private previousHeight = 0;
  /** Terminal size of the last application-viewport frame (see renderApplicationViewport). */
  private previousAppWidth = 0;
  private previousAppHeight = 0;
  private readonly inputAuthority = new InputAuthority<Component>();
  private readonly cancelResolver = new CancelResolver();
  private cancelKeyMatcher: ((data: string) => boolean) | undefined;
  private pointerRegions: readonly PublishedPointerRegion[] = [];
  private pointerCoverage: readonly PointerCoverage[] = [];
  private pointerOverlayBounds: readonly PointerOverlayBounds[] = [];
  private pointerDragCapture: PointerDragCapture | undefined;
  private pointerDragCaptureSuspended = false;
  private pointerClickCapture: PointerClickCapture | undefined;
  private pointerOutsideClickCapture: PointerOutsideClickCapture | undefined;
  private pointerDragRepeatEvent:
    | Extract<TuiPointerInputEvent, { readonly action: "move" }>
    | undefined;
  private pointerDragRepeatTimer: ReturnType<typeof setTimeout> | undefined;
  private pointerHoverTarget:
    | (Pick<
        PublishedPointerRegion,
        "owner" | "id" | "captureKey" | "column" | "row" | "width" | "height"
      > & {
        readonly pointerColumn: number;
        readonly pointerRow: number;
      })
    | undefined;
  private pointerRegionsWidth = 0;
  private pointerRegionsHeight = 0;
  private pointerGeometryPublished = false;
  private pointerTrackingPolicy: EffectivePointerPolicy = "none";
  private dragTrackingActive = false;
  private textSelectionMode = false;
  private textSelectionBannerRow: number | undefined;
  private inputListeners = new Set<InputListener>();
  private linePainter: ((line: string, width: number) => string) | undefined;

  /** Global callback for debug key (Shift+Ctrl+D). Called before input is forwarded to focused component. */
  public onDebug?: () => void;
  /** Observers of text selection mode, for hosts that mirror it in their own chrome. */
  public onTextSelectionModeChange?: (active: boolean) => void;
  private renderRequested = false;
  private renderTimer: ReturnType<typeof setTimeout> | undefined;
  private lastRenderAt = 0;
  private static readonly MIN_RENDER_INTERVAL_MS = 16;
  private static readonly MAX_RENDER_INTERVAL_MS = 250;
  private static readonly POINTER_DRAG_REPEAT_INTERVAL_MS = 50;
  private renderIntervalMs = TUI.MIN_RENDER_INTERVAL_MS;
  private slowRenderStreak = 0;
  private cursorRow = 0; // Logical cursor row (end of rendered content)
  private hardwareCursorRow = 0; // Actual terminal cursor row (may differ due to IME positioning)
  private showHardwareCursor = process.env.SYPI_HARDWARE_CURSOR === "1";
  private clearOnShrink = process.env.SYPI_CLEAR_ON_SHRINK === "1"; // Clear empty rows when content shrinks (default: off)
  private maxLinesRendered = 0; // Track terminal's working area (max lines ever rendered)
  private previousViewportTop = 0; // Track previous viewport top for resize-aware cursor moves
  private fullRedrawCount = 0;
  private performanceMetrics: TuiPerformanceState = {
    enabled: false,
    renderCount: 0,
    totalRenderMs: 0,
    maxRenderMs: 0,
    slowRenderCount: 0,
    fullRedraws: 0,
  };
  private lifecycle: TuiLifecycle = "paused";
  private pendingOsc11BackgroundReplies = 0;
  private pendingOsc11BackgroundQueries: PendingOsc11BackgroundQuery[] = [];
  private pendingTerminalQueryCancels = new Set<() => void>();
  private terminalColorSchemeListeners = new Set<(scheme: TerminalColorScheme) => void>();
  private terminalColorSchemeNotificationsEnabled = false;
  private readonly logDirectory: string;
  private debugLogFailureReported = false;

  // Overlay stack for modal components rendered on top of base content
  private focusOrderCounter = 0;
  private overlayStack: OverlayStackEntry[] = [];
  private overlayFocusRestore: OverlayFocusRestoreState = { status: "inactive" };
  private altScreenActive = false;
  private altPreviousLines: string[] = [];
  private alternateScreenSurface: "application" | "fullscreen" | undefined;
  private applicationViewport = false;

  constructor(terminal: Terminal, showHardwareCursor?: boolean, logDirectory?: string) {
    super();
    this.terminal = terminal;
    this.logDirectory =
      logDirectory ?? process.env.SYPI_CODING_AGENT_DIR ?? path.join(os.homedir(), ".sypi");
    if (showHardwareCursor !== undefined) {
      this.showHardwareCursor = showHardwareCursor;
    }
  }

  private reportDebugLogFailure(error: unknown): void {
    if (this.debugLogFailureReported) return;
    this.debugLogFailureReported = true;
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sypi tui: debug log unavailable: ${detail}\n`);
  }

  override addChild(component: Component): void {
    super.addChild(component);
    this.refreshRootMount();
  }

  override removeChild(component: Component): void {
    if (!this.children.includes(component)) return;
    const detachedOwner =
      this.inputAuthority.owner !== null &&
      this.containsComponent(component, this.inputAuthority.owner);
    super.removeChild(component);
    if (detachedOwner) this.setFocus(null);
    // The detached subtree is still rooted at `component` (its own children
    // remain attached to it), so its hit regions can be dropped precisely
    // while every other surface's stay live for the interim frame.
    this.dropPointerRegionsOwnedBy(component);
    this.refreshRootMount();
  }

  override clear(): void {
    const owner = this.inputAuthority.owner;
    const detachedOwner =
      owner !== null && this.children.some((child) => this.containsComponent(child, owner));
    super.clear();
    if (detachedOwner) this.setFocus(null);
    this.pointerRegions = [];
    this.pointerCoverage = [];
    this.pointerOverlayBounds = [];
    this.clearPointerDragCapture();
    this.clearPointerClickCapture();
    this.pointerHoverTarget = undefined;
    this.refreshRootMount();
  }

  /** Drop hit regions and coverage owned by a detached subtree; keep the rest. */
  private dropPointerRegionsOwnedBy(component: Component): void {
    const owned = (target: Component): boolean =>
      target === component || this.containsComponent(component, target);
    this.pointerRegions = this.pointerRegions.filter((region) => !owned(region.owner));
    this.pointerCoverage = this.pointerCoverage.filter((coverage) => !owned(coverage.owner));
    this.pointerOverlayBounds = this.pointerOverlayBounds.filter((bounds) => !owned(bounds.owner));
    if (this.pointerHoverTarget !== undefined && owned(this.pointerHoverTarget.owner)) {
      this.pointerHoverTarget = undefined;
    }
    if (this.pointerDragCapture !== undefined && owned(this.pointerDragCapture.region.owner)) {
      this.clearPointerDragCapture();
    }
    if (this.pointerClickCapture !== undefined && owned(this.pointerClickCapture.region.owner)) {
      this.clearPointerClickCapture();
    }
    if (
      this.pointerOutsideClickCapture !== undefined &&
      owned(this.pointerOutsideClickCapture.overlay.component)
    ) {
      this.clearPointerClickCapture();
    }
  }

  /**
   * Root mount changes (header/footer swaps, surface re-attach) re-layout the
   * frame but never change terminal geometry. Keep the surviving pointer
   * regions until the new frame renders: hard-clearing them here drops every
   * press that lands in the throttled render window, and under CPU load that
   * window is long enough for a real click to vanish (the stale frame is
   * still what the user sees, so routing against it is the correct interim).
   * Geometry-changing events (resize, teardown) still clear explicitly.
   */
  private refreshRootMount(): void {
    this.syncPointerTracking();
    this.requestRender();
  }

  get fullRedraws(): number {
    return this.fullRedrawCount;
  }

  setPerformanceMetricsEnabled(enabled: boolean): void {
    if (!enabled) {
      this.performanceMetrics.enabled = false;
      return;
    }
    this.performanceMetrics = {
      enabled: true,
      renderCount: 0,
      totalRenderMs: 0,
      maxRenderMs: 0,
      slowRenderCount: 0,
      fullRedraws: 0,
    };
  }

  getPerformanceMetrics(): TuiPerformanceSnapshot {
    return {
      renderCount: this.performanceMetrics.renderCount,
      totalRenderMs: this.performanceMetrics.totalRenderMs,
      maxRenderMs: this.performanceMetrics.maxRenderMs,
      slowRenderCount: this.performanceMetrics.slowRenderCount,
      fullRedraws: this.performanceMetrics.fullRedraws,
    };
  }

  private recordPerformanceFullRedraw(): void {
    if (this.performanceMetrics.enabled) this.performanceMetrics.fullRedraws += 1;
  }

  getShowHardwareCursor(): boolean {
    return this.showHardwareCursor;
  }

  setShowHardwareCursor(enabled: boolean): void {
    if (this.showHardwareCursor === enabled) return;
    this.showHardwareCursor = enabled;
    if (!enabled && this.lifecycle === "running") {
      this.terminal.hideCursor();
    }
    this.requestRender();
  }

  getClearOnShrink(): boolean {
    return this.clearOnShrink;
  }

  /**
   * Set whether to trigger full re-render when content shrinks.
   * When true (default), empty rows are cleared when content shrinks.
   * When false, empty rows remain (reduces redraws on slower terminals).
   */
  setClearOnShrink(enabled: boolean): void {
    this.clearOnShrink = enabled;
  }

  /** Apply host-owned canvas paint after composition but before terminal resets. */
  setLinePainter(painter: ((line: string, width: number) => string) | undefined): void {
    this.linePainter = painter;
    this.requestRender(true);
  }

  /**
   * Give the mounted application one balanced alternate-screen lifecycle.  This
   * is distinct from temporary fullscreen overlays, which may replace this
   * frame without borrowing another terminal buffer.
   */
  setApplicationViewport(enabled: boolean): void {
    if (this.applicationViewport === enabled) return;
    this.applicationViewport = enabled;
    this.requestRender(true);
  }

  /** Whether application copy mode currently owns pointer selection. */
  isTextSelectionMode(): boolean {
    return this.textSelectionMode;
  }

  /**
   * Keep pointer reports in the app so copy mode can scroll and drag-select the
   * transcript while keyboard input remains with the focused component.
   */
  setTextSelectionMode(active: boolean): void {
    if (this.textSelectionMode === active) return;
    this.textSelectionMode = active;
    this.clearPointerDragCapture();
    this.clearPointerClickCapture();
    this.syncPointerTracking();
    this.onTextSelectionModeChange?.(active);
    this.requestRender(true);
  }

  toggleTextSelectionMode(): void {
    this.setTextSelectionMode(!this.textSelectionMode);
  }

  /** First bound key for the selection-mode toggle, for hints and the banner. */
  private textSelectionKeyLabel(): string {
    return getKeybindings().getKeys("tui.pointer.textSelection")[0] ?? "";
  }

  setCancelKeyMatcher(matcher: ((data: string) => boolean) | undefined): void {
    this.cancelKeyMatcher = matcher;
  }

  registerCancelClaim(claim: CancelClaim): () => void {
    return this.cancelResolver.register(claim);
  }

  resolveCancel(gesture: CancelGesture, focusedFallback?: () => void): boolean {
    return (
      this.cancelResolver.resolve(gesture, this.getContextCancelClaims(focusedFallback)).status ===
      "settled"
    );
  }

  private getContextCancelClaims(focusedFallback?: () => void): readonly CancelClaim[] {
    const claims: CancelClaim[] = [];
    const seen = new Set<CancelClaim>();
    const visit = (component: Component): void => {
      const claim = component.cancelClaim;
      if (claim?.rung === "request" && !seen.has(claim)) {
        seen.add(claim);
        claims.push(claim);
      }
      if (component instanceof Container) {
        for (const child of component.children) visit(child);
      }
    };
    for (const child of this.children) visit(child);
    for (const overlay of this.overlayStack) visit(overlay.component);
    const focusedClaim = this.getFocusedCancelClaim();
    if (focusedClaim !== undefined && !seen.has(focusedClaim)) claims.push(focusedClaim);
    if (focusedClaim === undefined && focusedFallback !== undefined) {
      claims.push({ rung: "focused-layer", isActive: () => true, settle: focusedFallback });
    }
    return claims;
  }

  private getFocusedCancelClaim(): CancelClaim | undefined {
    const owner = this.inputAuthority.owner;
    const topVisible = this.getTopmostVisibleOverlay();
    if (topVisible === undefined) return owner?.cancelClaim;
    if (
      owner === topVisible.component ||
      (owner !== null && topVisible.options?.focusDescendants?.includes(owner))
    ) {
      return owner.cancelClaim ?? topVisible.component.cancelClaim;
    }
    return topVisible.component.cancelClaim;
  }

  private dispatchKeyToComponent(component: Component, data: string): void {
    if (component.inputLayer !== undefined) {
      component.inputLayer.handleInput({ type: "key", data });
      return;
    }
    component.handleInput?.(data);
  }

  setFocus(component: Component | null): void {
    this.setFocusInternal({ component, overlayFocusRestore: "clear" });
  }

  /** The component that currently owns keyboard input, if any. */
  getFocus(): Component | null {
    return this.inputAuthority.owner;
  }

  private setFocusInternal({
    component,
    overlayFocusRestore,
  }: {
    component: Component | null;
    overlayFocusRestore: OverlayFocusRestorePolicy;
  }): void {
    const previousFocus = this.inputAuthority.owner;
    let nextFocus = component;
    const previousFocusedOverlay = previousFocus
      ? this.overlayStack.find(
          (entry) => entry.component === previousFocus && this.isOverlayVisible(entry),
        )
      : undefined;
    const nextFocusIsOverlay = nextFocus
      ? this.overlayStack.some((entry) => entry.component === nextFocus)
      : false;
    const restoreState = this.getVisibleOverlayFocusRestore();
    if (nextFocus && !nextFocusIsOverlay) {
      if (restoreState.status === "blocked" && restoreState.blockedBy === previousFocus) {
        if (
          restoreState.resume.status === "focus-target" ||
          !this.isComponentMounted(restoreState.blockedBy)
        ) {
          nextFocus = this.resolveBlockedOverlayFocusResume(restoreState);
        } else {
          this.overlayFocusRestore = {
            status: "blocked",
            overlay: restoreState.overlay,
            blockedBy: nextFocus,
            resume: restoreState.resume,
          };
        }
      } else if (
        previousFocusedOverlay &&
        restoreState.status !== "inactive" &&
        restoreState.overlay === previousFocusedOverlay &&
        !this.isOverlayFocusAncestor(previousFocusedOverlay, nextFocus)
      ) {
        this.overlayFocusRestore = {
          status: "blocked",
          overlay: previousFocusedOverlay,
          blockedBy: nextFocus,
          resume: { status: "restore-overlay" },
        };
      }
    } else if (nextFocus === null) {
      if (restoreState.status === "blocked" && restoreState.blockedBy === previousFocus) {
        nextFocus = this.resolveBlockedOverlayFocusResume(restoreState);
      } else if (overlayFocusRestore === "clear") {
        this.clearOverlayFocusRestore();
      }
    }

    if (isFocusable(this.inputAuthority.owner)) {
      this.inputAuthority.owner.focused = false;
    }

    this.inputAuthority.setOwner(nextFocus);

    if (this.pointerDragCapture?.owner !== nextFocus) {
      this.clearPointerDragCapture();
    }
    if (
      (this.pointerClickCapture !== undefined && this.pointerClickCapture.owner !== nextFocus) ||
      (this.pointerOutsideClickCapture !== undefined &&
        this.pointerOutsideClickCapture.owner !== nextFocus)
    ) {
      this.clearPointerClickCapture();
    }

    if (isFocusable(nextFocus)) {
      nextFocus.focused = true;
    }

    const focusedOverlay = nextFocus
      ? this.overlayStack.find(
          (entry) => entry.component === nextFocus && this.isOverlayVisible(entry),
        )
      : undefined;
    if (focusedOverlay) {
      this.overlayFocusRestore = { status: "eligible", overlay: focusedOverlay };
    }
    this.syncPointerTracking();
  }

  private clearOverlayFocusRestore(): void {
    this.overlayFocusRestore = { status: "inactive" };
  }

  private clearOverlayFocusRestoreFor(overlay: OverlayStackEntry): void {
    if (
      this.overlayFocusRestore.status !== "inactive" &&
      this.overlayFocusRestore.overlay === overlay
    ) {
      this.clearOverlayFocusRestore();
    }
  }

  private resolveBlockedOverlayFocusResume(
    restoreState: BlockedOverlayFocusRestoreState,
  ): Component | null {
    if (restoreState.resume.status === "restore-overlay") return restoreState.overlay.component;
    this.clearOverlayFocusRestore();
    return restoreState.resume.target;
  }

  private getVisibleOverlayFocusRestore(): OverlayFocusRestoreState {
    const restoreState = this.overlayFocusRestore;
    if (restoreState.status === "inactive") return restoreState;
    if (
      !this.overlayStack.includes(restoreState.overlay) ||
      !this.isOverlayVisible(restoreState.overlay)
    ) {
      return { status: "inactive" };
    }
    return restoreState;
  }

  private isOverlayFocusAncestor(entry: OverlayStackEntry, component: Component): boolean {
    const visited = new Set<Component>();
    let current = entry.preFocus;
    while (current && !visited.has(current)) {
      visited.add(current);
      if (current === component) return true;
      current =
        this.overlayStack.find((overlay) => overlay.component === current)?.preFocus ?? null;
    }
    return false;
  }

  private retargetOverlayPreFocus(removed: OverlayStackEntry): void {
    for (const overlay of this.overlayStack) {
      if (overlay !== removed && overlay.preFocus === removed.component) {
        overlay.preFocus = removed.preFocus;
      }
    }
  }

  private isComponentMounted(component: Component): boolean {
    return this.children.some((child) => this.containsComponent(child, component));
  }

  private containsComponent(root: Component, target: Component): boolean {
    if (root === target) return true;
    if (!(root instanceof Container)) return false;
    return root.children.some((child) => this.containsComponent(child, target));
  }

  /**
   * Show an overlay component with configurable positioning and sizing.
   * Returns a handle to control the overlay's visibility.
   */
  showOverlay(component: Component, options?: OverlayOptions): OverlayHandle {
    const entry: OverlayStackEntry = {
      component,
      ...(options === undefined ? {} : { options }),
      preFocus: this.inputAuthority.owner,
      hidden: false,
      focusOrder: ++this.focusOrderCounter,
    };
    this.overlayStack.push(entry);
    this.clearPointerRegions();
    // Only focus if overlay is actually visible
    const capturesFocus = !options?.nonCapturing && this.isOverlayVisible(entry);
    if (capturesFocus) {
      this.setFocus(component);
    }
    this.releaseTextSelectionFrame(capturesFocus);
    if (this.lifecycle === "running") this.terminal.hideCursor();
    this.requestRender();

    // Return handle for controlling this overlay
    return {
      hide: () => {
        this.hideOverlayEntry(entry);
      },
      setHidden: (hidden: boolean) => {
        if (entry.hidden === hidden) return;
        this.clearPointerRegions();
        entry.hidden = hidden;
        // Update focus when hiding/showing
        let recapturesFocus = false;
        if (hidden) {
          this.clearOverlayFocusRestoreFor(entry);
          // If this overlay had focus, move focus to next visible or preFocus
          if (this.inputAuthority.owner === component) {
            const topVisible = this.getTopmostVisibleOverlay();
            this.setFocus(topVisible?.component ?? entry.preFocus);
          }
        } else {
          // Restore focus to this overlay when showing (if it's actually visible)
          recapturesFocus = !options?.nonCapturing && this.isOverlayVisible(entry);
          if (recapturesFocus) {
            entry.focusOrder = ++this.focusOrderCounter;
            this.setFocus(component);
          }
        }
        this.releaseTextSelectionFrame(recapturesFocus);
        this.requestRender();
      },
      isHidden: () => entry.hidden,
      focus: () => {
        if (!this.overlayStack.includes(entry) || !this.isOverlayVisible(entry)) return;
        entry.focusOrder = ++this.focusOrderCounter;
        this.setFocus(component);
        this.requestRender();
      },
      unfocus: (unfocusOptions) => {
        const isFocused = this.inputAuthority.owner === component;
        const restoreState = this.overlayFocusRestore;
        const hasPendingRestore =
          restoreState.status !== "inactive" && restoreState.overlay === entry;
        if (!isFocused && !hasPendingRestore) return;
        if (
          restoreState.status === "blocked" &&
          restoreState.overlay === entry &&
          this.inputAuthority.owner === restoreState.blockedBy
        ) {
          if (unfocusOptions) {
            this.overlayFocusRestore = {
              status: "blocked",
              overlay: entry,
              blockedBy: restoreState.blockedBy,
              resume: { status: "focus-target", target: unfocusOptions.target },
            };
          } else {
            this.clearOverlayFocusRestore();
          }
          this.requestRender();
          return;
        }
        this.clearOverlayFocusRestoreFor(entry);
        if (isFocused || unfocusOptions) {
          const topVisible = this.getTopmostVisibleOverlay();
          const fallbackTarget =
            topVisible && topVisible !== entry ? topVisible.component : entry.preFocus;
          this.setFocus(unfocusOptions ? unfocusOptions.target : fallbackTarget);
        }
        this.requestRender();
      },
      isFocused: () => this.inputAuthority.owner === component,
    };
  }

  /** Hide the topmost overlay and restore previous focus. */
  hideOverlay(): void {
    const overlay = this.overlayStack[this.overlayStack.length - 1];
    if (overlay !== undefined) this.hideOverlayEntry(overlay);
  }

  /** Hide one overlay and restore the focus that was underneath it. */
  private hideOverlayEntry(entry: OverlayStackEntry): void {
    const index = this.overlayStack.indexOf(entry);
    if (index === -1) return;
    this.clearPointerRegions();
    this.clearOverlayFocusRestoreFor(entry);
    this.retargetOverlayPreFocus(entry);
    this.overlayStack.splice(index, 1);
    if (this.inputAuthority.owner === entry.component) {
      const topVisible = this.getTopmostVisibleOverlay();
      this.setFocus(topVisible?.component ?? entry.preFocus);
    }
    if (this.overlayStack.length === 0 && this.lifecycle === "running") this.terminal.hideCursor();
    this.releaseTextSelectionFrame(false);
    this.requestRender();
  }

  /** End copy mode when a newly focused overlay takes over the keyboard. */
  private releaseTextSelectionFrame(endsMode: boolean): void {
    if (!this.textSelectionMode) return;
    if (endsMode) this.setTextSelectionMode(false);
  }

  /** Check if there are any visible overlays */
  hasOverlay(): boolean {
    return this.overlayStack.some((o) => this.isOverlayVisible(o));
  }

  /** Check if an overlay entry is currently visible */
  private isOverlayVisible(entry: OverlayStackEntry): boolean {
    if (entry.hidden) return false;
    if (entry.options?.visible) {
      return entry.options.visible(this.terminal.columns, this.terminal.rows);
    }
    return true;
  }

  /** Find the visual-frontmost visible capturing overlay, if any */
  private getTopmostVisibleOverlay(): OverlayStackEntry | undefined {
    let topmost: OverlayStackEntry | undefined;
    for (const overlay of this.overlayStack) {
      if (overlay.options?.nonCapturing || !this.isOverlayVisible(overlay)) continue;
      if (!topmost || overlay.focusOrder > topmost.focusOrder) {
        topmost = overlay;
      }
    }
    return topmost;
  }

  /** Render root children with each direct child as its own input-region owner. */
  private renderFrame(width: number, height: number, collector: RegionCollector): string[] {
    const lines: string[] = [];
    for (const child of this.children) {
      const context = collector.context(child, lines.length);
      const childLines =
        child.renderViewport?.(width, height, context) ?? child.render(width, context);
      lines.push(...childLines);
    }
    return lines;
  }

  private publishPointerRegions(
    regions: readonly PublishedPointerRegion[],
    coverage: readonly PointerCoverage[],
    viewportTop: number,
    bannerLogicalRow = this.textSelectionBannerRow,
    overlayBounds: readonly PointerOverlayBounds[] = [],
  ): void {
    const bannerRow = bannerLogicalRow === undefined ? undefined : bannerLogicalRow - viewportTop;
    const visibleRegions: PublishedPointerRegion[] = [];
    for (const region of regions) {
      const visible = { ...region, row: region.row - viewportTop };
      if (
        bannerRow === undefined ||
        bannerRow < visible.row ||
        bannerRow >= visible.row + visible.height
      ) {
        visibleRegions.push(visible);
        continue;
      }
      const height = bannerRow - visible.row;
      if (height > 0) visibleRegions.push({ ...visible, height });
    }
    this.pointerRegions = visibleRegions.filter(
      (region) => region.row + region.height > 0 && region.row < this.terminal.rows,
    );
    const dragCapture = this.pointerDragCapture;
    if (dragCapture !== undefined) {
      const currentRegion = regions.find(
        (region) =>
          region.owner === dragCapture.region.owner &&
          region.captureKey === dragCapture.region.captureKey,
      );
      const capturingOverlay = this.getTopmostVisibleOverlay();
      if (
        currentRegion?.supportsDrag === true &&
        (capturingOverlay === undefined || currentRegion.owner === capturingOverlay.component)
      ) {
        this.pointerDragCapture = {
          owner: dragCapture.owner,
          region: { ...currentRegion, row: currentRegion.row - viewportTop },
        };
        this.pointerDragCaptureSuspended = false;
      } else {
        this.clearPointerDragCapture();
      }
    }
    const clickCapture = this.pointerClickCapture;
    if (clickCapture !== undefined) {
      const currentRegion = regions.find(
        (region) =>
          region.owner === clickCapture.region.owner &&
          region.captureKey === clickCapture.region.captureKey,
      );
      const capturingOverlay = this.getTopmostVisibleOverlay();
      if (
        currentRegion?.activateOnRelease === true &&
        currentRegion.supportsDrag !== true &&
        (capturingOverlay === undefined || currentRegion.owner === capturingOverlay.component)
      ) {
        this.pointerClickCapture = {
          owner: clickCapture.owner,
          region: { ...currentRegion, row: currentRegion.row - viewportTop },
        };
      } else {
        this.clearPointerClickCapture();
      }
    }
    this.pointerRegionsWidth = this.terminal.columns;
    this.pointerRegionsHeight = this.terminal.rows;
    this.pointerGeometryPublished = true;
    this.pointerCoverage = coverage
      .map((region) => ({ ...region, row: region.row - viewportTop }))
      .filter((region) => region.row + region.height > 0 && region.row < this.terminal.rows);
    this.pointerOverlayBounds = overlayBounds
      .map((bounds) => ({ ...bounds, row: bounds.row - viewportTop }))
      .filter((bounds) => bounds.row + bounds.height > 0 && bounds.row < this.terminal.rows);
  }

  private clearPointerRegions(preserveDragCapture = false): void {
    this.pointerRegions = [];
    this.pointerCoverage = [];
    this.pointerOverlayBounds = [];
    if (preserveDragCapture && this.pointerDragCapture !== undefined) {
      this.pointerDragCaptureSuspended = true;
    } else {
      this.clearPointerDragCapture();
    }
    this.clearPointerClickCapture();
    this.pointerHoverTarget = undefined;
    this.pointerRegionsWidth = 0;
    this.pointerRegionsHeight = 0;
  }

  private clearPointerDragCapture(): void {
    this.pointerDragCapture = undefined;
    this.pointerDragCaptureSuspended = false;
    this.clearPointerDragRepeat();
  }

  private clearPointerClickCapture(): void {
    this.pointerClickCapture = undefined;
    this.pointerOutsideClickCapture = undefined;
  }

  private clearPointerDragRepeat(): void {
    if (this.pointerDragRepeatTimer !== undefined) {
      clearTimeout(this.pointerDragRepeatTimer);
      this.pointerDragRepeatTimer = undefined;
    }
    this.pointerDragRepeatEvent = undefined;
  }

  private armPointerDragRepeat(
    event: Extract<TuiPointerInputEvent, { readonly action: "move" }>,
    region: PublishedPointerRegion,
  ): void {
    if (event.row >= region.row && event.row < region.row + region.height) {
      this.clearPointerDragRepeat();
      return;
    }
    this.pointerDragRepeatEvent = event;
    if (this.pointerDragRepeatTimer !== undefined) return;
    this.pointerDragRepeatTimer = setTimeout(() => {
      this.pointerDragRepeatTimer = undefined;
      const repeatEvent = this.pointerDragRepeatEvent;
      if (
        this.lifecycle !== "running" ||
        repeatEvent === undefined ||
        this.pointerDragCapture === undefined ||
        this.pointerDragCaptureSuspended
      ) {
        this.clearPointerDragRepeat();
        return;
      }
      if (this.routePointer(repeatEvent) !== "delivered") {
        this.clearPointerDragRepeat();
        return;
      }
      this.syncPointerTracking();
      this.requestRender();
    }, TUI.POINTER_DRAG_REPEAT_INTERVAL_MS);
  }

  private getPointerPolicy(owner: Component | null): EffectivePointerPolicy {
    // While a drag is captured on a drag-capable surface, keep motion reports
    // armed so the selection can be followed to its release, even under an
    // otherwise click-only owner.
    if (this.pointerDragCapture?.region.supportsDrag === true) return "full";
    // Copy mode owns wheel and left-button gestures so the transcript remains
    // scrollable while a drag selects text in the app.
    if (this.textSelectionMode) return "copy";
    if (owner === null) {
      // No focus owner: keep clicks and wheel armed whenever rendered regions
      // are reachable (e.g. the app scroll surface). Nothing reachable disarms
      // tracking so the terminal keeps native text selection.
      if (this.hasReachableWheelDragRegion() && this.hasReachableClickOnlyRegion()) {
        return "wheel-drag";
      }
      if (this.hasReachableWheelOnlyRegion() && this.hasReachableClickOnlyRegion()) {
        return "wheel-click";
      }
      return this.hasReachablePointerRegion() ? "click-only" : "none";
    }
    const ownerOverlay = this.overlayStack.find(
      (entry) =>
        this.isOverlayVisible(entry) &&
        (entry.component === owner || entry.options?.focusDescendants?.includes(owner) === true),
    );
    const ownerPolicy = owner.inputLayer?.pointerPolicy ?? owner.pointerPolicy;
    const visibleOverlay = this.getTopmostVisibleOverlay();
    if (visibleOverlay !== undefined) {
      const overlayPolicy =
        visibleOverlay.component.inputLayer?.pointerPolicy ??
        visibleOverlay.component.pointerPolicy;
      return (
        visibleOverlay.options?.pointerPolicy ??
        (ownerOverlay === visibleOverlay ? ownerPolicy : undefined) ??
        overlayPolicy ??
        (visibleOverlay.options?.fullscreen ? "full" : "click-only")
      );
    }
    if (this.hasReachableNonCapturingFullPointerOverlay()) return "full";
    if (ownerPolicy !== undefined && ownerPolicy !== "none") return ownerPolicy;
    // A keyboard-only owner may lease button reporting for wheel and scrollbar
    // input. Routing still admits only those passive regions; Shift-click stays
    // terminal-owned.
    if (this.hasReachableWheelDragRegion()) return "wheel-drag";
    if (this.hasReachableClickOnlyRegion()) return "wheel-click";
    return this.hasReachableWheelOnlyRegion() ? "wheel-only" : "none";
  }

  /** A visible passive overlay may opt into hover and wheel without taking keyboard focus. */
  private hasReachableNonCapturingFullPointerOverlay(): boolean {
    if (this.getTopmostVisibleOverlay() !== undefined) return false;
    return this.overlayStack.some(
      (entry) =>
        entry.options?.nonCapturing === true &&
        entry.options.pointerPolicy === "full" &&
        this.isOverlayVisible(entry) &&
        this.pointerRegions.some(
          (region) => region.owner === entry.component && !this.isPointerRegionFullyCovered(region),
        ),
    );
  }

  private hasReachablePointerRegion(): boolean {
    const capturingOverlay = this.getTopmostVisibleOverlay();
    return this.pointerRegions.some(
      (region) =>
        (capturingOverlay === undefined || region.owner === capturingOverlay.component) &&
        !this.isPointerRegionFullyCovered(region),
    );
  }

  private hasReachableWheelOnlyRegion(): boolean {
    const capturingOverlay = this.getTopmostVisibleOverlay();
    return this.pointerRegions.some(
      (region) =>
        region.wheelOnly === true &&
        (capturingOverlay === undefined || region.owner === capturingOverlay.component) &&
        !this.isPointerRegionFullyCovered(region),
    );
  }

  private hasReachableClickOnlyRegion(): boolean {
    const capturingOverlay = this.getTopmostVisibleOverlay();
    return this.pointerRegions.some(
      (region) =>
        region.clickOnly === true &&
        (capturingOverlay === undefined || region.owner === capturingOverlay.component) &&
        !this.isPointerRegionFullyCovered(region),
    );
  }

  private hasReachableWheelDragRegion(): boolean {
    const capturingOverlay = this.getTopmostVisibleOverlay();
    return this.pointerRegions.some(
      (region) =>
        region.wheelOnly === true &&
        region.supportsDrag === true &&
        (capturingOverlay === undefined || region.owner === capturingOverlay.component) &&
        !this.isPointerRegionFullyCovered(region),
    );
  }

  /** Keep terminal selection available when an overlay hides every actionable cell. */
  private isPointerRegionFullyCovered(region: PublishedPointerRegion): boolean {
    let remaining: PointerCoverage[] = [region];
    for (const coverage of this.pointerCoverage) {
      if (coverage.owner === region.owner) continue;
      const next: PointerCoverage[] = [];
      for (const uncovered of remaining) {
        next.push(...this.subtractPointerCoverage(uncovered, coverage));
      }
      remaining = next;
      if (remaining.length === 0) return true;
    }
    return false;
  }

  private subtractPointerCoverage(
    region: PointerCoverage,
    coverage: PointerCoverage,
  ): PointerCoverage[] {
    const left = Math.max(region.column, coverage.column);
    const right = Math.min(region.column + region.width, coverage.column + coverage.width);
    const top = Math.max(region.row, coverage.row);
    const bottom = Math.min(region.row + region.height, coverage.row + coverage.height);
    if (left >= right || top >= bottom) return [region];

    const remaining: PointerCoverage[] = [];
    const add = (column: number, row: number, width: number, height: number): void => {
      if (width > 0 && height > 0)
        remaining.push({ owner: region.owner, column, row, width, height });
    };
    add(region.column, region.row, region.width, top - region.row);
    add(region.column, bottom, region.width, region.row + region.height - bottom);
    add(region.column, top, left - region.column, bottom - top);
    add(right, top, region.column + region.width - right, bottom - top);
    return remaining;
  }

  private syncPointerTracking(): void {
    if (this.lifecycle !== "running") return;
    const policy = this.getPointerPolicy(this.inputAuthority.owner);
    const dragActive = this.pointerDragCapture?.region.supportsDrag === true;
    const textSelectionDrag = this.pointerDragCapture?.region.textSelectionSurface === true;
    if (policy === this.pointerTrackingPolicy && dragActive === this.dragTrackingActive) return;
    const sequence =
      policy === "none"
        ? POINTER_TRACKING_OFF
        : dragActive
          ? textSelectionDrag
            ? POINTER_TRACKING_DRAG
            : POINTER_TRACKING_FULL
          : policy === "full"
            ? POINTER_TRACKING_FULL
            : POINTER_TRACKING_CLICK;
    this.terminal.write(sequence);
    this.pointerTrackingPolicy = policy;
    this.dragTrackingActive = dragActive;
  }

  private restorePointerTracking(failures: unknown[]): void {
    // Always disarm, even when the TUI's own policy is "none": a board or
    // shell surface may have armed tracking directly on the terminal while
    // the TUI never asked for reports, and an exit path that skips this
    // write leaves SGR mouse garbage on the shell. Writing off is a no-op
    // when nothing is armed, so it is safe and idempotent on every path.
    try {
      this.terminal.write(POINTER_TRACKING_OFF);
      this.pointerTrackingPolicy = "none";
      this.dragTrackingActive = false;
    } catch (error: unknown) {
      collectFailure(failures, error);
    }
  }

  private routePointer(event: TuiPointerInputEvent): InputDispatchResult {
    this.normalizeFocusedOverlay();
    const owner = this.inputAuthority.owner;
    const policy = this.getPointerPolicy(owner);
    const capturingOverlay = this.getTopmostVisibleOverlay();
    const overlayPointerPolicy =
      capturingOverlay?.options?.pointerPolicy ??
      capturingOverlay?.component.inputLayer?.pointerPolicy ??
      capturingOverlay?.component.pointerPolicy;
    const directPointer = owner !== null && owner.inputLayer?.directPointer === true;
    const eventInTerminal =
      event.column >= 0 &&
      event.row >= 0 &&
      event.column < this.terminal.columns &&
      event.row < this.terminal.rows;
    if (!eventInTerminal) {
      if (event.action === "release" && event.button === 0) {
        this.clearPointerDragCapture();
        this.clearPointerClickCapture();
        this.syncPointerTracking();
      }
      return "filtered";
    }
    if (!acceptsEffectivePointer(policy, event)) {
      // Shift-click is reserved for terminal selection. Its release still
      // ends an earlier application drag, but must not reach the component.
      if (event.action === "release" && event.button === 0) {
        this.clearPointerDragCapture();
        this.clearPointerClickCapture();
        this.syncPointerTracking();
      }
      return "filtered";
    }
    const dragCapture = this.pointerDragCapture;
    const pointerGeometryCurrent =
      this.pointerRegionsWidth === this.terminal.columns &&
      this.pointerRegionsHeight === this.terminal.rows;
    if (
      dragCapture !== undefined &&
      (this.pointerDragCaptureSuspended || !pointerGeometryCurrent)
    ) {
      this.pointerDragCaptureSuspended = true;
      if (event.action === "release" && event.button === 0) {
        this.clearPointerDragCapture();
        this.clearPointerClickCapture();
        this.syncPointerTracking();
      }
      return "filtered";
    }
    if (
      event.action === "release" &&
      event.button === 0 &&
      dragCapture !== undefined &&
      dragCapture.owner !== owner
    ) {
      this.clearPointerDragCapture();
      this.clearPointerClickCapture();
      this.syncPointerTracking();
    }
    if (dragCapture !== undefined && dragCapture.owner === owner && this.isDragEvent(event)) {
      const intent = this.toDragIntent(event, dragCapture.region);
      if (event.action === "release") {
        this.clearPointerDragCapture();
        this.syncPointerTracking();
      }
      if (intent === undefined) return "filtered";
      try {
        dragCapture.region.handlePointer(intent);
      } catch (error: unknown) {
        this.clearPointerDragCapture();
        this.syncPointerTracking();
        throw error;
      }
      if (event.action === "move" && this.pointerDragCapture !== undefined) {
        this.armPointerDragRepeat(event, this.pointerDragCapture.region);
      }
      return "delivered";
    }
    // A null focus owner has no input layer to fall back to, so the raw
    // direct-pointer escape hatch is unavailable; rendered regions alone
    // keep clicks and wheel alive without a keyboard focus.
    if (!pointerGeometryCurrent) {
      if (
        !this.pointerGeometryPublished &&
        directPointer &&
        policy !== "copy" &&
        policy !== "wheel-only" &&
        policy !== "wheel-click" &&
        policy !== "wheel-drag"
      ) {
        return this.inputAuthority.dispatchPointer(event, policy);
      }
      if (event.action === "release" && event.button === 0) {
        this.clearPointerClickCapture();
        this.syncPointerTracking();
      }
      return "filtered";
    }
    if (dragCapture !== undefined && event.action === "move" && event.button !== 0) {
      this.clearPointerDragCapture();
      this.syncPointerTracking();
      return "filtered";
    }

    const outsideClickCapture = this.pointerOutsideClickCapture;
    if (outsideClickCapture !== undefined && event.action === "release" && event.button === 0) {
      this.clearPointerClickCapture();
      if (capturingOverlay !== outsideClickCapture.overlay) return "delivered";
      if (this.isInsideCapturingOverlay(outsideClickCapture.overlay, event.column, event.row))
        return "delivered";
      this.resolveCancel(
        {
          kind: "pointer",
          data: event.data,
          column: event.column,
          row: event.row,
        },
        () => this.dispatchKeyToComponent(outsideClickCapture.overlay.component, "\x1b"),
      );
      return "delivered";
    }

    const clickCapture = this.pointerClickCapture;
    if (clickCapture !== undefined && event.action === "release" && event.button === 0) {
      this.clearPointerClickCapture();
      const filter = clickCapture.region.clickOnly === true ? "click-only" : "activate";
      const region = this.findPointerRegion(event.column, event.row, filter);
      if (
        region === undefined ||
        region.owner !== clickCapture.region.owner ||
        region.captureKey !== clickCapture.region.captureKey
      ) {
        return "filtered";
      }
      this.pointerHoverTarget = undefined;
      const intent: PointerIntent = {
        kind: "activate",
        column: event.column - region.column,
        row: event.row - region.row,
        ...(this.textSelectionMode ? { copyMode: true } : {}),
      };
      try {
        region.handlePointer(intent);
      } catch (error: unknown) {
        this.clearPointerDragCapture();
        this.syncPointerTracking();
        throw error;
      }
      return "delivered";
    }

    const regionFilter =
      policy === "copy"
        ? event.action === "wheel"
          ? "wheel-only"
          : "activate"
        : policy === "wheel-only"
          ? "wheel-only"
          : policy === "wheel-click"
            ? event.action === "wheel"
              ? "wheel-only"
              : "click-only"
            : policy === "wheel-drag"
              ? event.action === "wheel"
                ? "wheel-only"
                : "wheel-drag"
              : event.action === "wheel"
                ? "scroll"
                : event.action === "move"
                  ? "hover"
                  : "activate";
    // A local click action is event-specific, so it outranks an overlapping
    // wheel/selection surface even when that broad surface was published last.
    const isLeftButtonEvent =
      (event.action === "press" || event.action === "release") && event.button === 0;
    const localClickRegion = isLeftButtonEvent
      ? policy === "copy"
        ? (this.findPointerRegion(event.column, event.row, "text-selection") ??
          this.findPointerRegion(event.column, event.row, "click-only") ??
          this.findPointerRegion(event.column, event.row, "wheel-drag"))
        : policy === "click-only"
          ? (this.findPointerRegion(event.column, event.row, "click-only") ??
            this.findPointerRegion(event.column, event.row, "wheel-drag") ??
            this.findPointerRegion(event.column, event.row, "activate"))
          : this.findPointerRegion(event.column, event.row, "click-only")
      : undefined;
    const region =
      localClickRegion ?? this.findPointerRegion(event.column, event.row, regionFilter);
    if (region === undefined) {
      if (event.action === "move") this.pointerHoverTarget = undefined;
      if (
        capturingOverlay !== undefined &&
        event.action === "press" &&
        event.button === 0 &&
        this.isInsideCapturingOverlay(capturingOverlay, event.column, event.row)
      ) {
        this.pointerHoverTarget = undefined;
        return "delivered";
      }
      if (capturingOverlay !== undefined && event.action === "press" && event.button === 0) {
        this.clearPointerClickCapture();
        if (overlayPointerPolicy !== undefined && overlayPointerPolicy !== "none") {
          if (
            this.resolveCancel(
              {
                kind: "pointer",
                data: event.data,
                column: event.column,
                row: event.row,
              },
              () => this.dispatchKeyToComponent(capturingOverlay.component, "\x1b"),
            )
          ) {
            this.pointerHoverTarget = undefined;
            return "delivered";
          }
        }
        this.pointerOutsideClickCapture = { owner, overlay: capturingOverlay };
        this.pointerHoverTarget = undefined;
        return "delivered";
      }
      if (
        capturingOverlay !== undefined &&
        event.action === "press" &&
        event.button === 2 &&
        this.isInsideCapturingOverlay(capturingOverlay, event.column, event.row)
      ) {
        this.pointerHoverTarget = undefined;
        return "delivered";
      }
      if (
        capturingOverlay !== undefined &&
        event.action === "press" &&
        event.button === 2 &&
        this.resolveCancel(
          {
            kind: "pointer",
            data: event.data,
            column: event.column,
            row: event.row,
          },
          () => this.dispatchKeyToComponent(capturingOverlay.component, "\x1b"),
        )
      ) {
        this.pointerHoverTarget = undefined;
        return "delivered";
      }
      if (
        directPointer &&
        policy !== "copy" &&
        policy !== "wheel-only" &&
        policy !== "wheel-click" &&
        policy !== "wheel-drag"
      ) {
        return this.inputAuthority.dispatchPointer(event, policy);
      }
      return "filtered";
    }
    if (event.action === "move") {
      const previous = this.pointerHoverTarget;
      if (
        previous?.owner === region.owner &&
        previous.id === region.id &&
        previous.captureKey === region.captureKey &&
        previous.column === region.column &&
        previous.row === region.row &&
        previous.width === region.width &&
        previous.height === region.height &&
        previous.pointerColumn === event.column &&
        previous.pointerRow === event.row
      ) {
        return "filtered";
      }
      this.pointerHoverTarget = {
        owner: region.owner,
        id: region.id,
        captureKey: region.captureKey,
        column: region.column,
        row: region.row,
        width: region.width,
        height: region.height,
        pointerColumn: event.column,
        pointerRow: event.row,
      };
    }
    const intent = this.toPointerIntent(event, region);
    if (intent === undefined) return "filtered";
    if (
      intent.copyMode === true &&
      (intent.kind === "activate" || intent.kind === "hover") &&
      region.supportsDrag !== true &&
      region.textSelectionSurface !== true
    ) {
      if (intent.kind === "hover") this.pointerHoverTarget = undefined;
      return "filtered";
    }
    if (intent.kind === "scroll") {
      // Scrolling can replace the item under a stationary pointer. Do not
      // suppress its next motion just because the rectangle stayed stable.
      this.pointerHoverTarget = undefined;
    }
    if (intent.kind === "activate" || intent.kind === "dismiss") {
      this.pointerHoverTarget = undefined;
    }
    if (
      intent.kind === "dismiss" &&
      this.resolveCancel(
        {
          kind: "pointer",
          data: event.data,
          column: event.column,
          row: event.row,
        },
        () => region.handlePointer(intent),
      )
    ) {
      return "delivered";
    }
    // Only regions that opt into drag support capture the press; everything
    // else stays click-only and never receives drag intents on release. Arm
    // motion before invoking the handler so a held pointer cannot outrun it.
    if (
      intent.kind === "activate" &&
      event.action === "press" &&
      event.button === 0 &&
      region.activateOnRelease === true &&
      region.supportsDrag !== true
    ) {
      this.clearPointerClickCapture();
      this.pointerClickCapture = { owner, region };
      this.pointerHoverTarget = undefined;
      return "delivered";
    }
    // Only regions that opt into drag support capture the press; everything
    // else stays click-only and never receives drag intents on release. Arm
    // motion before invoking the handler so a held pointer cannot outrun it.
    if (
      intent.kind === "activate" &&
      event.action === "press" &&
      event.button === 0 &&
      region.supportsDrag === true
    ) {
      this.clearPointerDragCapture();
      this.pointerDragCapture = { owner, region };
      this.pointerDragCaptureSuspended = false;
      this.syncPointerTracking();
    }
    try {
      region.handlePointer(intent);
    } catch (error: unknown) {
      this.clearPointerDragCapture();
      this.syncPointerTracking();
      throw error;
    }
    return "delivered";
  }

  private isDragEvent(event: TuiPointerInputEvent): boolean {
    return event.action === "release"
      ? event.button === 0
      : event.action === "move" && event.button === 0;
  }

  private toDragIntent(
    event: TuiPointerInputEvent,
    region: PublishedPointerRegion,
  ): PointerIntent | undefined {
    if (!this.isDragEvent(event)) return undefined;
    return {
      kind: "drag",
      phase: event.action === "release" ? "end" : "move",
      column: event.column - region.column,
      row: event.row - region.row,
      ...(this.textSelectionMode ? { copyMode: true } : {}),
    };
  }

  private findPointerRegion(
    column: number,
    row: number,
    filter:
      | "any"
      | "activate"
      | "click-only"
      | "hover"
      | "scroll"
      | "text-selection"
      | "wheel-only"
      | "wheel-drag" = "any",
  ): PublishedPointerRegion | undefined {
    const capturingOverlay = this.getTopmostVisibleOverlay();
    for (let index = this.pointerRegions.length - 1; index >= 0; index -= 1) {
      const region = this.pointerRegions[index];
      if (
        region === undefined ||
        (filter === "activate" && region.wheelOnly === true) ||
        (filter === "click-only" && region.clickOnly !== true) ||
        (filter === "hover" && (region.clickOnly === true || region.wheelOnly === true)) ||
        (filter === "scroll" && region.clickOnly === true) ||
        (filter === "text-selection" && region.textSelectionSurface !== true) ||
        (filter === "wheel-only" && region.wheelOnly !== true) ||
        (filter === "wheel-drag" && (region.wheelOnly !== true || region.supportsDrag !== true)) ||
        (capturingOverlay !== undefined && region.owner !== capturingOverlay.component) ||
        column < region.column ||
        row < region.row ||
        column >= region.column + region.width ||
        row >= region.row + region.height
      ) {
        continue;
      }
      if (this.isPointerCovered(region.owner, column, row)) return undefined;
      return region;
    }
    return undefined;
  }

  private isPointerCovered(owner: Component, column: number, row: number): boolean {
    for (let index = this.pointerCoverage.length - 1; index >= 0; index -= 1) {
      const coverage = this.pointerCoverage[index];
      if (
        coverage === undefined ||
        coverage.owner === owner ||
        column < coverage.column ||
        row < coverage.row ||
        column >= coverage.column + coverage.width ||
        row >= coverage.row + coverage.height
      ) {
        continue;
      }
      return true;
    }
    return false;
  }

  private isInsideCapturingOverlay(
    overlay: OverlayStackEntry,
    column: number,
    row: number,
  ): boolean {
    return this.pointerOverlayBounds.some(
      (bounds) =>
        bounds.owner === overlay.component &&
        column >= bounds.column &&
        column < bounds.column + bounds.width &&
        row >= bounds.row &&
        row < bounds.row + bounds.height,
    );
  }

  private toPointerIntent(
    event: TuiPointerInputEvent,
    region: PublishedPointerRegion,
  ): PointerIntent | undefined {
    const column = event.column - region.column;
    const row = event.row - region.row;
    if (event.action === "wheel") {
      return { kind: "scroll", column, row, delta: event.delta };
    }
    if (event.action === "move") {
      return {
        kind: "hover",
        column,
        row,
        ...(this.textSelectionMode ? { copyMode: true } : {}),
      };
    }
    if (event.action !== "press") return undefined;
    if (event.button === 0) {
      return {
        kind: "activate",
        column,
        row,
        ...(this.textSelectionMode ? { copyMode: true } : {}),
      };
    }
    if (event.button === 2) {
      return { kind: "dismiss", column, row };
    }
    return undefined;
  }

  override invalidate(): void {
    super.invalidate();
    for (const overlay of this.overlayStack) overlay.component.invalidate?.();
  }

  start(): void {
    if (this.lifecycle === "disposed") throw new TuiDisposedError();
    if (this.lifecycle === "running") return;
    try {
      this.terminal.start(
        (data) => this.handleInput(data),
        () => {
          this.clearPointerRegions(true);
          this.requestRender();
        },
      );
      this.lifecycle = "running";
      this.terminal.hideCursor();
      this.syncPointerTracking();
      if (this.terminalColorSchemeNotificationsEnabled) {
        this.terminal.write("\x1b[?2031h");
      }
      this.queryCellSize();
      this.requestRender();
    } catch (error: unknown) {
      this.lifecycle = "paused";
      const failures: unknown[] = [error];
      this.restorePointerTracking(failures);
      try {
        this.terminal.stop();
      } catch (stopError: unknown) {
        collectFailure(failures, stopError);
      }
      reportLifecycleFailures(failures, "one or more TUI start operations failed");
    }
  }

  addInputListener(listener: InputListener): () => void {
    this.inputListeners.add(listener);
    return () => {
      this.inputListeners.delete(listener);
    };
  }

  removeInputListener(listener: InputListener): void {
    this.inputListeners.delete(listener);
  }

  onTerminalColorSchemeChange(listener: (scheme: TerminalColorScheme) => void): () => void {
    this.terminalColorSchemeListeners.add(listener);
    return () => {
      this.terminalColorSchemeListeners.delete(listener);
    };
  }

  setTerminalColorSchemeNotifications(enabled: boolean): void {
    if (this.terminalColorSchemeNotificationsEnabled === enabled) {
      return;
    }
    this.terminalColorSchemeNotificationsEnabled = enabled;
    if (this.lifecycle === "running") {
      this.terminal.write(enabled ? "\x1b[?2031h" : "\x1b[?2031l");
    }
  }

  private queryCellSize(): void {
    if (this.lifecycle !== "running") return;
    // Only query if terminal supports images (cell size is only used for image rendering)
    if (!getCapabilities().images) {
      return;
    }
    // Query terminal for cell size in pixels: CSI 16 t
    // Response format: CSI 6 ; height ; width t
    this.terminal.write("\x1b[16t");
  }

  stop(): void {
    if (this.lifecycle !== "running") return;
    this.lifecycle = "paused";
    const failures: unknown[] = [];
    this.cancelScheduledRender();
    this.clearPointerRegions();
    this.cancelPendingTerminalQueries(failures);
    this.restoreTerminal(failures);
    this.resetRenderState();
    reportLifecycleFailures(failures, "one or more TUI pause operations failed");
  }

  /** Permanently stop terminal ownership and dispose every mounted resource. */
  dispose(): void {
    if (this.lifecycle === "disposed") return;
    const restoreTerminal = this.lifecycle === "running";
    this.lifecycle = "disposed";
    const failures: unknown[] = [];
    this.cancelScheduledRender();
    this.cancelPendingTerminalQueries(failures);

    const focused = this.inputAuthority.owner;
    if (isFocusable(focused)) focused.focused = false;
    this.inputAuthority.setOwner(null);
    this.clearPointerRegions();
    this.clearOverlayFocusRestore();

    const mounted = [...this.children, ...this.overlayStack.map((entry) => entry.component)];
    this.children = [];
    this.overlayStack = [];
    disposeComponents(mounted, new Set<Component>(), failures);

    this.inputListeners.clear();
    this.cancelResolver.clear();
    this.cancelKeyMatcher = undefined;
    this.terminalColorSchemeListeners.clear();
    this.onDebug = undefined;
    if (restoreTerminal) this.restoreTerminal(failures);
    this.resetRenderState();
    reportLifecycleFailures(failures, "one or more TUI teardown operations failed");
  }

  private cancelScheduledRender(): void {
    this.renderRequested = false;
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = undefined;
    }
    // A cancelled render will never reach doRender(), so any test waiter
    // blocked on it would otherwise hang forever.
    this.notifyTestRenderWaiters();
  }

  private cancelPendingTerminalQueries(failures: unknown[]): void {
    const cancels = [...this.pendingTerminalQueryCancels];
    this.pendingTerminalQueryCancels.clear();
    for (const cancel of cancels) {
      try {
        cancel();
      } catch (error: unknown) {
        collectFailure(failures, error);
      }
    }
    this.pendingOsc11BackgroundQueries = [];
    this.pendingOsc11BackgroundReplies = 0;
  }

  private restoreTerminal(failures: unknown[]): void {
    this.restorePointerTracking(failures);
    const usedAlternateScreen = this.altScreenActive;
    if (usedAlternateScreen) {
      try {
        this.terminal.write("\x1b[?1049l");
        this.altScreenActive = false;
        this.altPreviousLines = [];
      } catch (error: unknown) {
        collectFailure(failures, error);
      }
    }
    if (this.terminalColorSchemeNotificationsEnabled) {
      try {
        this.terminal.write("\x1b[?2031l");
      } catch (error: unknown) {
        collectFailure(failures, error);
      }
    }
    // Move cursor to the end of the content to prevent overwriting/artifacts on exit
    if (!usedAlternateScreen && this.previousLines.length > 0) {
      // Overwrite the inverted cursor with a normal space to clear the artifact
      try {
        this.terminal.write(" ");
      } catch (error: unknown) {
        collectFailure(failures, error);
      }
      const targetRow = this.previousLines.length; // Line after the last content
      const lineDiff = targetRow - this.hardwareCursorRow;
      try {
        if (lineDiff > 0) {
          this.terminal.write(`\x1b[${lineDiff}B`);
        } else if (lineDiff < 0) {
          this.terminal.write(`\x1b[${-lineDiff}A`);
        }
      } catch (error: unknown) {
        collectFailure(failures, error);
      }
      try {
        this.terminal.write("\r\n");
      } catch (error: unknown) {
        collectFailure(failures, error);
      }
    }

    try {
      this.terminal.showCursor();
    } catch (error: unknown) {
      collectFailure(failures, error);
    }
    try {
      this.terminal.stop();
    } catch (error: unknown) {
      collectFailure(failures, error);
    }
  }

  private resetRenderState(): void {
    this.previousLines = [];
    this.previousKittyImageIds.clear();
    this.previousWidth = 0;
    this.previousHeight = 0;
    this.cursorRow = 0;
    this.hardwareCursorRow = 0;
    this.maxLinesRendered = 0;
    this.previousViewportTop = 0;
    this.previousAppWidth = 0;
    this.previousAppHeight = 0;
    this.altPreviousLines = [];
    this.alternateScreenSurface = undefined;
    this.lastRenderAt = 0;
    this.renderIntervalMs = TUI.MIN_RENDER_INTERVAL_MS;
    this.slowRenderStreak = 0;
    this.clearPointerRegions();
  }

  requestRender(force = false): void {
    if (this.lifecycle !== "running") return;
    if (force) {
      this.previousLines = [];
      this.previousWidth = -1; // -1 triggers widthChanged, forcing a full clear
      this.previousHeight = -1; // -1 triggers heightChanged, forcing a full clear
      this.cursorRow = 0;
      this.hardwareCursorRow = 0;
      this.maxLinesRendered = 0;
      this.previousViewportTop = 0;
      this.previousAppWidth = 0;
      this.previousAppHeight = 0;
      this.altPreviousLines = [];
      if (this.renderTimer) {
        clearTimeout(this.renderTimer);
        this.renderTimer = undefined;
      }
      this.renderRequested = true;
      process.nextTick(() => {
        if (this.lifecycle !== "running" || !this.renderRequested) {
          return;
        }
        this.renderRequested = false;
        this.flushRender();
      });
      return;
    }
    if (this.renderRequested) return;
    this.renderRequested = true;
    process.nextTick(() => this.scheduleRender());
  }

  private scheduleRender(): void {
    if (this.lifecycle !== "running" || this.renderTimer || !this.renderRequested) {
      return;
    }
    const elapsed = performance.now() - this.lastRenderAt;
    const delay = Math.max(0, this.renderIntervalMs - elapsed);
    this.renderTimer = setTimeout(() => {
      this.renderTimer = undefined;
      if (this.lifecycle !== "running" || !this.renderRequested) {
        return;
      }
      this.renderRequested = false;
      this.flushRender();
      if (this.renderRequested) {
        this.scheduleRender();
      }
    }, delay);
  }

  private flushRender(): void {
    const startedAt = performance.now();
    try {
      this.doRender();
    } finally {
      const elapsed = performance.now() - startedAt;
      this.lastRenderAt = performance.now();
      this.updateRenderCadence(elapsed);
      this.notifyTestRenderWaiters();
    }
  }

  private updateRenderCadence(elapsed: number): void {
    if (elapsed > TUI.MIN_RENDER_INTERVAL_MS) {
      this.slowRenderStreak += 1;
      if (this.slowRenderStreak >= 2) {
        this.renderIntervalMs = Math.min(
          TUI.MAX_RENDER_INTERVAL_MS,
          Math.max(this.renderIntervalMs, Math.ceil(elapsed * 2)),
        );
      }
      return;
    }

    this.slowRenderStreak = 0;
    this.renderIntervalMs = Math.max(
      TUI.MIN_RENDER_INTERVAL_MS,
      this.renderIntervalMs - TUI.MIN_RENDER_INTERVAL_MS / 2,
    );
  }

  private testRenderWaiters: Array<() => void> = [];

  private notifyTestRenderWaiters(): void {
    if (this.testRenderWaiters.length === 0) return;
    const waiters = this.testRenderWaiters;
    this.testRenderWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /**
   * Test-only: resolves once any render currently requested or scheduled has
   * flushed through doRender(), or immediately if none is pending. Suites that
   * cannot use fake timers (e.g. node:test) use this instead of a fixed sleep
   * to observe the throttled render pipeline deterministically.
   */
  async waitForRenderForTest(): Promise<void> {
    if (!this.renderRequested && !this.renderTimer) return;
    await new Promise<void>((resolve) => {
      this.testRenderWaiters.push(resolve);
      if (!this.renderRequested && !this.renderTimer) {
        const index = this.testRenderWaiters.indexOf(resolve);
        if (index !== -1) this.testRenderWaiters.splice(index, 1);
        resolve();
      }
    });
  }

  private handleInput(data: string): void {
    if (this.lifecycle !== "running") return;
    if (this.consumeOsc11BackgroundResponse(data)) {
      return;
    }
    if (this.consumeTerminalColorSchemeReport(data)) {
      return;
    }
    // Mouse reports are package-owned protocol input. Do not give raw
    // extension listeners or keyboard handlers a chance to reinterpret or
    // consume them as text; a malformed report is dropped as pointer noise.
    if (data.startsWith("\x1b[<")) {
      const pointer = decodePointerInput(data);
      if (pointer === undefined) return;
      if (this.routePointer(pointer) === "delivered") {
        this.syncPointerTracking();
        this.requestRender();
      }
      return;
    }
    // Once the keyboard changes selection, the next real mouse movement may
    // reclaim it even if the pointer stayed inside the same rendered row.
    this.pointerHoverTarget = undefined;

    // Host-owned and deliberately ahead of cancellation and extension
    // listeners: while the mouse is released to the terminal, no surface may
    // hold the user inside a mode they cannot see a way out of.
    if (this.handleTextSelectionKey(data)) return;

    // Cancellation is host-owned: extension listeners may observe or rewrite
    // ordinary keys but cannot suppress an already-bound global abort.
    if (this.resolveKeyboardCancel(data)) {
      this.syncPointerTracking();
      this.requestRender();
      return;
    }

    if (this.inputListeners.size > 0) {
      let current = data;
      for (const listener of this.inputListeners) {
        const result = listener(current);
        if (result?.consume) {
          this.syncPointerTracking();
          this.requestRender();
          return;
        }
        if (result?.data !== undefined) {
          current = result.data;
        }
      }
      if (current.length === 0) {
        return;
      }
      data = current;
    }

    // Consume terminal cell size responses without blocking unrelated input.
    if (this.consumeCellSizeResponse(data)) {
      return;
    }

    // Global debug key handler (Shift+Ctrl+D)
    if (matchesKey(data, "shift+ctrl+d") && this.onDebug) {
      this.onDebug();
      return;
    }

    // Resolved a second time because a listener above may have rewritten data
    // into a cancel key, and because a listener may have hidden the overlay
    // that held focus when the first attempt ran.
    if (this.resolveKeyboardCancel(data)) {
      this.syncPointerTracking();
      this.requestRender();
      return;
    }

    // Keyboard input stays with the one focused authority; pointer reports
    // have already been validated and resolved through rendered regions.
    if (this.inputAuthority.dispatchKey(data) === "delivered") {
      this.syncPointerTracking();
      this.requestRender();
    }
  }

  /** Toggle key, plus escape as the always-available way out of the mode. */
  private handleTextSelectionKey(data: string): boolean {
    if (getKeybindings().matches(data, "tui.pointer.textSelection")) {
      this.toggleTextSelectionMode();
      return true;
    }
    if (!this.textSelectionMode) return false;
    if (matchesKey(data, "escape")) {
      this.setTextSelectionMode(false);
      return true;
    }
    // Typing means the user has moved on. Ordinary text ends the mode and then
    // goes where it was headed;
    // escape sequences do not, so a focus report or a cursor reply cannot
    // re-arm the mouse in the middle of a drag.
    if (isPrintableInput(data)) this.setTextSelectionMode(false);
    return false;
  }

  /** Restore focus from an overlay which became invisible outside input delivery. */
  private normalizeFocusedOverlay(): void {
    // If focused component is an overlay, verify it's still visible
    // (visibility can change due to terminal resize or visible() callback)
    const focusedOverlay = this.overlayStack.find((o) => o.component === this.inputAuthority.owner);
    if (focusedOverlay && !this.isOverlayVisible(focusedOverlay)) {
      // Focused overlay is no longer visible, redirect to topmost visible overlay
      const topVisible = this.getTopmostVisibleOverlay();
      if (topVisible) {
        this.setFocus(topVisible.component);
      } else {
        this.setFocusInternal({
          component: focusedOverlay.preFocus,
          overlayFocusRestore: "preserve",
        });
      }
    }

    const focusIsOverlay = this.overlayStack.some((o) => o.component === this.inputAuthority.owner);
    if (!focusIsOverlay) {
      const restoreState = this.getVisibleOverlayFocusRestore();
      if (restoreState.status === "eligible") {
        this.setFocus(restoreState.overlay.component);
      } else if (
        restoreState.status === "blocked" &&
        restoreState.blockedBy !== this.inputAuthority.owner
      ) {
        if (restoreState.resume.status === "restore-overlay") {
          this.setFocus(restoreState.overlay.component);
        } else {
          this.clearOverlayFocusRestore();
          this.setFocus(restoreState.resume.target);
        }
      }
    }
  }

  /** Resolve a host-bound keyboard cancellation after focus state is current. */
  private resolveKeyboardCancel(data: string): boolean {
    this.normalizeFocusedOverlay();
    const cancelOverlay = this.getTopmostVisibleOverlay();
    const dismissesOnEscape =
      cancelOverlay?.options?.dismissOnEscape === true && matchesKey(data, "escape");
    const legacyOverlayCancel =
      cancelOverlay !== undefined && this.getFocusedCancelClaim() === undefined
        ? () => this.dispatchKeyToComponent(cancelOverlay.component, data)
        : undefined;
    const cancelMatches = this.cancelKeyMatcher?.(data) === true;
    if (!cancelMatches && !dismissesOnEscape) return false;
    const resolved = this.resolveCancel({ kind: "keyboard", data }, legacyOverlayCancel);
    if (
      dismissesOnEscape &&
      cancelOverlay !== undefined &&
      this.overlayStack.includes(cancelOverlay)
    ) {
      this.hideOverlayEntry(cancelOverlay);
      return true;
    }
    return resolved;
  }

  private consumeOsc11BackgroundResponse(data: string): boolean {
    if (this.pendingOsc11BackgroundReplies <= 0) {
      return false;
    }

    if (!isOsc11BackgroundColorResponse(data)) {
      return false;
    }

    const rgb = parseOsc11BackgroundColor(data);
    const query = this.pendingOsc11BackgroundQueries.shift();
    this.pendingOsc11BackgroundReplies = this.pendingOsc11BackgroundQueries.length;
    query?.settle(rgb);
    return true;
  }

  private consumeTerminalColorSchemeReport(data: string): boolean {
    const scheme = parseTerminalColorSchemeReport(data);
    if (!scheme) {
      return false;
    }

    for (const listener of this.terminalColorSchemeListeners) {
      listener(scheme);
    }
    return true;
  }

  private consumeCellSizeResponse(data: string): boolean {
    // Response format: ESC [ 6 ; height ; width t
    const match = data.match(CELL_SIZE_RESPONSE_PATTERN);
    if (!match) {
      return false;
    }

    const heightPx = parseInt(match[1], 10);
    const widthPx = parseInt(match[2], 10);
    if (heightPx <= 0 || widthPx <= 0) {
      return true;
    }

    setCellDimensions({ widthPx, heightPx });
    // Invalidate all components so images re-render with correct dimensions.
    this.invalidate();
    this.requestRender();
    return true;
  }

  /**
   * Resolve overlay layout from options.
   * Returns { width, row, col, maxHeight } for rendering.
   */
  private resolveOverlayLayout(
    options: OverlayOptions | undefined,
    overlayHeight: number,
    termWidth: number,
    termHeight: number,
    anchorBounds?: { readonly row: number },
  ): { width: number; row: number; col: number; maxHeight: number | undefined } {
    const opt = options ?? {};
    if (opt.fullscreen) {
      return { width: Math.max(1, termWidth), row: 0, col: 0, maxHeight: Math.max(1, termHeight) };
    }

    // Parse margin (clamp to non-negative)
    const margin =
      typeof opt.margin === "number"
        ? { top: opt.margin, right: opt.margin, bottom: opt.margin, left: opt.margin }
        : (opt.margin ?? {});
    const marginTop = Number.isFinite(margin.top) ? Math.max(0, Math.floor(margin.top ?? 0)) : 0;
    const marginRight = Number.isFinite(margin.right)
      ? Math.max(0, Math.floor(margin.right ?? 0))
      : 0;
    const marginBottom = Number.isFinite(margin.bottom)
      ? Math.max(0, Math.floor(margin.bottom ?? 0))
      : 0;
    const marginLeft = Number.isFinite(margin.left) ? Math.max(0, Math.floor(margin.left ?? 0)) : 0;

    // Available space after margins
    const availWidth = Math.max(1, termWidth - marginLeft - marginRight);
    const availHeight = Math.max(1, termHeight - marginTop - marginBottom);

    // === Resolve width ===
    let width = parseSizeValue(opt.width, termWidth) ?? Math.min(80, availWidth);
    // Apply minWidth
    if (opt.minWidth !== undefined) {
      width = Math.max(width, opt.minWidth);
    }
    // Clamp to available space
    width = Number.isFinite(width)
      ? Math.max(1, Math.floor(Math.min(width, availWidth)))
      : availWidth;

    const anchorGap = Number.isFinite(opt.anchorGap)
      ? Math.max(0, Math.floor(opt.anchorGap ?? 0))
      : 1;
    const hasComponentAnchor = opt.anchorComponent !== undefined && anchorBounds !== undefined;

    // === Resolve maxHeight ===
    let maxHeight = parseSizeValue(opt.maxHeight, termHeight);
    if (hasComponentAnchor) {
      const availableAbove = Math.max(0, anchorBounds.row - marginTop - anchorGap);
      maxHeight = maxHeight === undefined ? availableAbove : Math.min(maxHeight, availableAbove);
    }
    // Clamp to available space
    if (maxHeight !== undefined) {
      maxHeight = Number.isFinite(maxHeight)
        ? Math.max(hasComponentAnchor ? 0 : 1, Math.floor(Math.min(maxHeight, availHeight)))
        : availHeight;
    }

    // Effective overlay height (may be clamped by maxHeight)
    const effectiveHeight =
      maxHeight !== undefined ? Math.min(overlayHeight, maxHeight) : overlayHeight;

    // === Resolve position ===
    let row: number;
    let col: number;

    if (opt.row !== undefined) {
      if (typeof opt.row === "string") {
        // Percentage: 0% = top, 100% = bottom (overlay stays within bounds)
        const match = opt.row.match(/^(\d+(?:\.\d+)?)%$/);
        if (match) {
          const maxRow = Math.max(0, availHeight - effectiveHeight);
          const percent = parseFloat(match[1]) / 100;
          row = marginTop + Math.floor(maxRow * percent);
        } else {
          // Invalid format, fall back to center
          row = this.resolveAnchorRow("center", effectiveHeight, availHeight, marginTop);
        }
      } else {
        // Absolute row position
        row = opt.row;
      }
    } else if (hasComponentAnchor) {
      row = anchorBounds.row - anchorGap - effectiveHeight;
    } else {
      // Anchor-based (default: center)
      const anchor = opt.anchor ?? "center";
      row = this.resolveAnchorRow(anchor, effectiveHeight, availHeight, marginTop);
    }

    if (opt.col !== undefined) {
      if (typeof opt.col === "string") {
        // Percentage: 0% = left, 100% = right (overlay stays within bounds)
        const match = opt.col.match(/^(\d+(?:\.\d+)?)%$/);
        if (match) {
          const maxCol = Math.max(0, availWidth - width);
          const percent = parseFloat(match[1]) / 100;
          col = marginLeft + Math.floor(maxCol * percent);
        } else {
          // Invalid format, fall back to center
          col = this.resolveAnchorCol("center", width, availWidth, marginLeft);
        }
      } else {
        // Absolute column position
        col = opt.col;
      }
    } else {
      // Anchor-based (default: center)
      const anchor = opt.anchor ?? "center";
      col = this.resolveAnchorCol(anchor, width, availWidth, marginLeft);
    }

    // Apply offsets
    if (!hasComponentAnchor && opt.offsetY !== undefined) row += opt.offsetY;
    if (opt.offsetX !== undefined) col += opt.offsetX;

    row = Number.isFinite(row) ? Math.floor(row) : marginTop;
    col = Number.isFinite(col) ? Math.floor(col) : marginLeft;

    // Clamp to terminal bounds (respecting margins)
    row = Math.max(marginTop, Math.min(row, termHeight - marginBottom - effectiveHeight));
    col = Math.max(marginLeft, Math.min(col, termWidth - marginRight - width));

    // Oversized margins can no longer be honored after a terminal shrinks.
    // Keep the painted and pointer geometry reachable inside the real frame.
    row = Math.max(
      0,
      Math.min(row, Math.max(0, termHeight - Math.min(effectiveHeight, termHeight))),
    );
    col = Math.max(0, Math.min(col, Math.max(0, termWidth - width)));

    return { width, row, col, maxHeight };
  }

  private resolveAnchorRow(
    anchor: OverlayAnchor,
    height: number,
    availHeight: number,
    marginTop: number,
  ): number {
    switch (anchor) {
      case "top-left":
      case "top-center":
      case "top-right":
        return marginTop;
      case "bottom-left":
      case "bottom-center":
      case "bottom-right":
        return marginTop + availHeight - height;
      case "left-center":
      case "center":
      case "right-center":
        return marginTop + Math.floor((availHeight - height) / 2);
    }
  }

  private resolveAnchorCol(
    anchor: OverlayAnchor,
    width: number,
    availWidth: number,
    marginLeft: number,
  ): number {
    switch (anchor) {
      case "top-left":
      case "left-center":
      case "bottom-left":
        return marginLeft;
      case "top-right":
      case "right-center":
      case "bottom-right":
        return marginLeft + availWidth - width;
      case "top-center":
      case "center":
      case "bottom-center":
        return marginLeft + Math.floor((availWidth - width) / 2);
    }
  }

  /** Composite all overlays into content lines (sorted by focusOrder, higher = on top). */
  private compositeOverlays(
    lines: string[],
    termWidth: number,
    termHeight: number,
    collector: RegionCollector,
    entries: readonly OverlayStackEntry[] = this.overlayStack,
  ): {
    lines: string[];
    coverage: readonly PointerCoverage[];
    overlayBounds: readonly PointerOverlayBounds[];
  } {
    if (entries.length === 0) return { lines, coverage: [], overlayBounds: [] };
    const result = [...lines];

    // The app frame's own scroll offset. Overlays are terminal-anchored and
    // must never re-anchor the frame, or opening a modal would jump the
    // transcript/editor to the top of the screen (and back on close).
    const frameHeight = result.length;
    const viewportStart = Math.max(0, frameHeight - termHeight);
    // Only the owned application frame is bottom-anchored (transcript and
    // editor pinned to the bottom of the terminal). The plain frame streams
    // top-anchored and must keep that layout, so overlays there never pad
    // the head. Padding goes above a short app frame so a
    // centered overlay cannot shift the frame up (jump-to-top on modal open).
    const framePad = this.applicationViewport ? Math.max(0, termHeight - frameHeight) : 0;
    if (framePad > 0) {
      for (let pad = 0; pad < framePad; pad += 1) result.unshift("");
      collector.shiftRows(framePad);
    }

    const getAnchorBounds = (
      options: OverlayOptions | undefined,
    ): { readonly row: number } | undefined => {
      const anchorComponent = options?.anchorComponent;
      if (anchorComponent === undefined) return undefined;
      const bounds = collector.getBounds(anchorComponent);
      if (bounds === undefined) return undefined;
      // Streaming frames render from the top and may leave the editor at row
      // zero; retain their legacy tail placement when there is no space above.
      const gap = Number.isFinite(options?.anchorGap)
        ? Math.max(0, Math.floor(options?.anchorGap ?? 0))
        : 1;
      const row = bounds.row + framePad - viewportStart;
      if (!this.applicationViewport && row <= gap) return undefined;
      return { row };
    };

    // Pre-render all visible overlays and calculate positions
    const rendered: {
      overlayLines: string[];
      row: number;
      col: number;
      w: number;
      owner: Component;
      nonCapturing: boolean;
      dimBackground: boolean;
      regions: readonly PublishedPointerRegion[];
    }[] = [];
    let minLinesNeeded = result.length;

    const visibleEntries = entries.filter((e) => this.isOverlayVisible(e));
    visibleEntries.sort((a, b) => a.focusOrder - b.focusOrder);
    for (const entry of visibleEntries) {
      const { component, options } = entry;
      const anchorBounds = getAnchorBounds(options);

      // Get layout with height=0 first to determine width and maxHeight
      // (width and maxHeight don't depend on overlay height)
      const { width, maxHeight } = this.resolveOverlayLayout(
        options,
        0,
        termWidth,
        termHeight,
        anchorBounds,
      );
      const minHeight =
        options?.minHeight !== undefined && Number.isFinite(options.minHeight)
          ? Math.max(0, Math.floor(options.minHeight))
          : undefined;
      if (minHeight !== undefined && maxHeight !== undefined && maxHeight < minHeight) continue;

      // Render component at calculated width
      const overlayCollector = new RegionCollector();
      const overlayContext = overlayCollector.context(component);
      let overlayLines =
        component.renderViewport?.(width, maxHeight ?? termHeight, overlayContext) ??
        component.render(width, overlayContext);

      // Apply maxHeight if specified
      if (maxHeight !== undefined && overlayLines.length > maxHeight) {
        overlayLines = overlayLines.slice(0, maxHeight);
      }

      // Get final row/col with actual overlay height
      const { row, col } = this.resolveOverlayLayout(
        options,
        overlayLines.length,
        termWidth,
        termHeight,
        anchorBounds,
      );

      rendered.push({
        overlayLines,
        row,
        col,
        w: width,
        owner: component,
        nonCapturing: options?.nonCapturing ?? false,
        dimBackground: options?.dimBackground === true,
        regions: overlayCollector.snapshot(),
      });
      minLinesNeeded = Math.max(minLinesNeeded, row + overlayLines.length);
    }

    // Pad only the tail so overlays have compositing room below the frame
    // end. The frame's viewport is derived from the frame alone (above), so
    // this extension never shifts the app frame. Excludes maxLinesRendered:
    // the historical high-water mark caused self-reinforcing inflation that
    // pushed content into scrollback on terminal widen.
    const workingHeight = Math.max(result.length, viewportStart + minLinesNeeded);

    // Extend result with empty lines if content is too short for overlay placement or working area
    while (result.length < workingHeight) {
      result.push("");
    }

    if (rendered.some(({ dimBackground }) => dimBackground)) {
      for (let i = 0; i < result.length; i += 1) {
        const line = result[i];
        if (line !== undefined && !isImageLine(line)) result[i] = dimLine(line);
      }
    }

    // Composite each overlay
    const coverage: PointerCoverage[] = [];
    const overlayBounds: PointerOverlayBounds[] = [];
    for (const { overlayLines, row, col, w, owner, nonCapturing, regions } of rendered) {
      if (!nonCapturing) {
        overlayBounds.push({
          owner,
          column: col,
          row: viewportStart + row,
          width: w,
          height: overlayLines.length,
        });
      }
      if (nonCapturing) {
        coverage.push({
          owner,
          column: col,
          row: viewportStart + row,
          width: w,
          height: overlayLines.length,
        });
      }
      collector.append(
        regions
          .map((region) => ({
            ...region,
            width: Math.min(region.width, w - region.column),
            height: Math.min(region.height, overlayLines.length - region.row),
          }))
          .filter((region) => region.width > 0 && region.height > 0),
        viewportStart + row,
        col,
      );
      for (let i = 0; i < overlayLines.length; i++) {
        const idx = viewportStart + row + i;
        if (idx >= 0 && idx < result.length) {
          // Defensive: truncate overlay line to declared width before compositing
          // (components should already respect width, but this ensures it)
          const truncatedOverlayLine =
            visibleWidth(overlayLines[i]) > w
              ? sliceByColumn(overlayLines[i], 0, w, true)
              : overlayLines[i];
          result[idx] = this.compositeLineAt(result[idx], truncatedOverlayLine, col, w, termWidth);
        }
      }
    }

    return { lines: result, coverage, overlayBounds };
  }

  private static readonly SEGMENT_RESET = "\x1b[0m\x1b]8;;\x07";

  /**
   * Paint the selection-mode banner over the bottom row of a fixed-height
   * frame. Overwriting rather than appending keeps every published pointer
   * region and the frame's own layout at the row it was measured at.
   */
  private applyTextSelectionBanner(lines: string[], width: number, height: number): string[] {
    this.textSelectionBannerRow = undefined;
    if (!this.textSelectionMode || height <= 0) return lines;
    const row = Math.min(height, lines.length) - 1;
    if (row < 0) return lines;
    this.textSelectionBannerRow = row;
    lines[row] = renderTextSelectionBanner(width, this.textSelectionKeyLabel());
    return lines;
  }

  private applyLineResets(lines: string[]): string[] {
    const reset = TUI.SEGMENT_RESET;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!isImageLine(line)) {
        lines[i] = normalizeTerminalOutput(line) + reset;
      }
    }
    return lines;
  }

  private collectKittyImageIds(lines: string[]): Set<number> {
    const ids = new Set<number>();
    for (const line of lines) {
      for (const id of extractKittyImageIds(line)) {
        ids.add(id);
      }
    }
    return ids;
  }

  private deleteKittyImages(ids: Iterable<number>): string {
    let buffer = "";
    for (const id of ids) {
      buffer += deleteKittyImage(id);
    }
    return buffer;
  }

  private getKittyImageReservedRows(
    lines: string[],
    index: number,
    maxIndex = lines.length - 1,
  ): number {
    const rows = extractKittyImageRows(lines[index] ?? "");
    if (rows <= 1) return 1;

    const maxRows = Math.min(rows, maxIndex - index + 1, lines.length - index);
    let reservedRows = 1;
    while (reservedRows < maxRows) {
      const line = lines[index + reservedRows] ?? "";
      if (isImageLine(line) || visibleWidth(line) > 0) break;
      reservedRows++;
    }
    return reservedRows;
  }

  private expandChangedRangeForKittyImages(
    firstChanged: number,
    lastChanged: number,
    newLines: string[],
  ): { firstChanged: number; lastChanged: number } {
    let expandedFirstChanged = firstChanged;
    let expandedLastChanged = lastChanged;
    const expandForLines = (lines: string[]): void => {
      for (let i = 0; i < lines.length; i++) {
        if (extractKittyImageIds(lines[i]).length === 0) continue;
        const blockEnd = i + this.getKittyImageReservedRows(lines, i) - 1;
        if (i >= firstChanged || (i <= lastChanged && blockEnd >= firstChanged)) {
          expandedFirstChanged = Math.min(expandedFirstChanged, i);
          expandedLastChanged = Math.max(expandedLastChanged, blockEnd);
        }
      }
    };

    expandForLines(this.previousLines);
    expandForLines(newLines);
    return { firstChanged: expandedFirstChanged, lastChanged: expandedLastChanged };
  }

  private deleteChangedKittyImages(firstChanged: number, lastChanged: number): string {
    if (firstChanged < 0 || lastChanged < firstChanged) return "";

    const ids = new Set<number>();
    const maxLine = Math.min(lastChanged, this.previousLines.length - 1);
    for (let i = firstChanged; i <= maxLine; i++) {
      for (const id of extractKittyImageIds(this.previousLines[i] ?? "")) {
        ids.add(id);
      }
    }

    return this.deleteKittyImages(ids);
  }

  /** Splice overlay content into a base line at a specific column. Single-pass optimized. */
  private compositeLineAt(
    baseLine: string,
    overlayLine: string,
    startCol: number,
    overlayWidth: number,
    totalWidth: number,
  ): string {
    if (isImageLine(baseLine)) return baseLine;

    // Single pass through baseLine extracts both before and after segments
    const afterStart = startCol + overlayWidth;
    const base = extractSegments(baseLine, startCol, afterStart, totalWidth - afterStart, true);

    // Extract overlay with width tracking (strict=true to exclude wide chars at boundary)
    const overlay = sliceWithWidth(overlayLine, 0, overlayWidth, true);

    // Pad segments to target widths
    const beforePad = Math.max(0, startCol - base.beforeWidth);
    const overlayPad = Math.max(0, overlayWidth - overlay.width);
    const actualBeforeWidth = Math.max(startCol, base.beforeWidth);
    const actualOverlayWidth = Math.max(overlayWidth, overlay.width);
    const afterTarget = Math.max(0, totalWidth - actualBeforeWidth - actualOverlayWidth);
    const afterPad = Math.max(0, afterTarget - base.afterWidth);

    // Compose result
    const r = TUI.SEGMENT_RESET;
    const result =
      base.before +
      " ".repeat(beforePad) +
      r +
      overlay.text +
      " ".repeat(overlayPad) +
      r +
      base.after +
      " ".repeat(afterPad);

    // CRITICAL: Always verify and truncate to terminal width.
    // This is the final safeguard against width overflow which would crash the TUI.
    // Width tracking can drift from actual visible width due to:
    // - Complex ANSI/OSC sequences (hyperlinks, colors)
    // - Wide characters at segment boundaries
    // - Edge cases in segment extraction
    const resultWidth = visibleWidth(result);
    if (resultWidth <= totalWidth) {
      return result;
    }
    // Truncate with strict=true to ensure we don't exceed totalWidth
    return sliceByColumn(result, 0, totalWidth, true);
  }

  /**
   * Find and extract cursor position from rendered lines.
   * Searches for CURSOR_MARKER, calculates its position, and strips it from the output.
   * Only scans the bottom terminal height lines (visible viewport).
   * @param lines - Rendered lines to search
   * @param height - Terminal height (visible viewport size)
   * @returns Cursor position { row, col } or null if no marker found
   */
  private extractCursorPosition(
    lines: string[],
    height: number,
  ): { row: number; col: number } | null {
    // Only scan the bottom `height` lines (visible viewport)
    const viewportTop = Math.max(0, lines.length - height);
    for (let row = lines.length - 1; row >= viewportTop; row--) {
      const line = lines[row];
      const markerIndex = line.indexOf(CURSOR_MARKER);
      if (markerIndex !== -1) {
        // Calculate visual column (width of text before marker)
        const beforeMarker = line.slice(0, markerIndex);
        const col = visibleWidth(beforeMarker);

        // Strip marker from the line
        lines[row] = line.slice(0, markerIndex) + line.slice(markerIndex + CURSOR_MARKER.length);

        return { row, col };
      }
    }
    return null;
  }

  private getTopmostVisibleFullscreenOverlay(): OverlayStackEntry | undefined {
    let topmost: OverlayStackEntry | undefined;
    for (const entry of this.overlayStack) {
      if (!entry.options?.fullscreen || !this.isOverlayVisible(entry)) continue;
      if (topmost === undefined || entry.focusOrder > topmost.focusOrder) topmost = entry;
    }
    return topmost;
  }

  private paintAlternateScreenViewport(
    lines: readonly string[],
    previousLines: readonly string[],
    height: number,
    sizeChanged: boolean,
  ): void {
    const hasPreviousFrame = !sizeChanged && previousLines.length === height && height > 0;
    const containsKittyImage =
      lines.some((line) => isImageLine(line)) || previousLines.some((line) => isImageLine(line));

    if (!hasPreviousFrame || containsKittyImage) {
      let buffer = sizeChanged ? "\x1b[2J" : "";
      buffer += "\x1b[?2026h\x1b[H";
      for (let row = 0; row < height; row += 1) {
        if (row > 0) buffer += "\r\n";
        buffer += `\x1b[2K${lines[row] ?? ""}`;
      }
      this.terminal.write(buffer + "\x1b[?2026l");
      this.recordPerformanceFullRedraw();
      return;
    }

    let buffer = "\x1b[?2026h";
    for (let row = 0; row < height; row += 1) {
      if (lines[row] === previousLines[row]) continue;
      buffer += `\x1b[${row + 1};1H\x1b[2K${lines[row] ?? ""}`;
    }
    buffer += `\x1b[${height};1H\x1b[?2026l`;
    this.terminal.write(buffer);
  }

  /** Fullscreen destinations repaint only their isolated alternate buffer. */
  private renderFullscreenOverlay(entry: OverlayStackEntry, width: number, height: number): void {
    const enteringFullscreen = this.alternateScreenSurface !== "fullscreen";
    if (enteringFullscreen) {
      // The next application frame must not diff against this different canvas.
      this.previousAppWidth = 0;
      this.previousAppHeight = 0;
      this.altPreviousLines = [];
      this.alternateScreenSurface = "fullscreen";
    }
    if (!this.altScreenActive && this.terminal.supportsAlternateScreen !== false) {
      this.terminal.write("\x1b[?1049h");
      this.altScreenActive = true;
      this.altPreviousLines = [];
    }
    const collector = new RegionCollector();
    const entryIndex = this.overlayStack.indexOf(entry);
    const visibleStack = entryIndex < 0 ? [entry] : this.overlayStack.slice(entryIndex);
    const composite = this.compositeOverlays([], width, height, collector, visibleStack);
    let lines = composite.lines.slice(0, height);
    let overlayBounds = composite.overlayBounds;
    // Vertically center short fullscreen content instead of cramming it at
    // the top: on a tall terminal a top-anchored board reads as a
    // one-third-height window rather than a fullscreen destination.
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    if (entry.options?.dismissOnEscape === true && lines.length < height) {
      lines.push(renderOverlayBackHint(width));
      collector.context(entry.component).publish({
        id: "fullscreen-back-hint",
        captureKey: "fullscreen-back-hint",
        column: 0,
        row: lines.length - 1,
        width,
        height: 1,
        clickOnly: true,
        handlePointer: (intent) => {
          if (intent.kind === "activate") this.hideOverlayEntry(entry);
        },
      });
    }
    const padTop = Math.max(0, Math.floor((height - lines.length) / 2));
    if (padTop > 0) {
      lines = [...Array(padTop).fill(""), ...lines];
      collector.shiftRows(padTop);
      overlayBounds = overlayBounds.map((bounds) => ({ ...bounds, row: bounds.row + padTop }));
    }
    while (lines.length < height) lines.push("");
    lines = this.applyTextSelectionBanner(lines, width, height);
    if (this.linePainter !== undefined) {
      lines = lines.map((line) =>
        isImageLine(line) ? line : (this.linePainter?.(line, width) ?? line),
      );
    }
    lines = this.applyLineResets(lines);
    this.publishPointerRegions(
      collector.snapshot(),
      composite.coverage,
      0,
      this.textSelectionBannerRow,
      overlayBounds,
    );
    this.syncPointerTracking();
    if (
      lines.length === this.altPreviousLines.length &&
      lines.every((line, index) => line === this.altPreviousLines[index])
    )
      return;
    // A resize leaves rows from the previous (larger) frame in the alternate
    // buffer beyond the new height; a plain per-row 2K rewrite cannot reach
    // them, so the terminal keeps showing stale full-width cells. Clear the
    // whole screen once whenever the dimensions changed.
    const sizeChanged =
      enteringFullscreen || this.previousAppWidth !== width || this.previousAppHeight !== height;
    this.paintAlternateScreenViewport(lines, this.altPreviousLines, height, sizeChanged);
    this.previousAppWidth = width;
    this.previousAppHeight = height;
    this.altPreviousLines = lines;
  }

  /** Render owned app frame in one terminal viewport, preserving scrollback on exit. */
  private renderApplicationViewport(width: number, height: number): void {
    const enteringApplication = this.alternateScreenSurface !== "application";
    if (enteringApplication) {
      this.altPreviousLines = [];
      this.previousAppWidth = 0;
      this.previousAppHeight = 0;
      this.alternateScreenSurface = "application";
    }
    if (!this.altScreenActive && this.terminal.supportsAlternateScreen !== false) {
      this.terminal.write("\x1b[?1049h");
      this.altScreenActive = true;
      this.altPreviousLines = [];
    }
    const collector = new RegionCollector();
    let lines = this.renderFrame(width, height, collector);
    // Pin the viewport to the app frame itself before overlay compositing:
    // overlays render over the frame without shifting it (jump-to-top fix).
    const frameViewportTop = Math.max(0, lines.length - height);
    let coverage: readonly PointerCoverage[] = [];
    let overlayBounds: readonly PointerOverlayBounds[] = [];
    if (this.overlayStack.length > 0) {
      const composite = this.compositeOverlays(lines, width, height, collector);
      lines = composite.lines;
      coverage = composite.coverage;
      overlayBounds = composite.overlayBounds;
    }
    const viewportTop = frameViewportTop;
    lines = lines.slice(viewportTop);
    // Short frames are bottom-anchored: the empty unshift padding moves the
    // rendered content down by `height - lines.length` rows, so pointer
    // regions must be shifted by the same amount or hits land above the
    // visible cell (e.g. a slash palette at 80 columns).
    const contentPadding = Math.max(0, height - lines.length);
    while (lines.length < height) lines.unshift("");
    lines = this.applyTextSelectionBanner(lines, width, height);
    if (this.linePainter !== undefined) {
      lines = lines.map((line) =>
        isImageLine(line) ? line : (this.linePainter?.(line, width) ?? line),
      );
    }
    lines = this.applyLineResets(lines);
    this.publishPointerRegions(
      collector.snapshot(),
      coverage,
      viewportTop - contentPadding,
      this.textSelectionMode ? height - 1 + viewportTop - contentPadding : undefined,
      overlayBounds,
    );
    this.syncPointerTracking();
    if (
      lines.length === this.altPreviousLines.length &&
      lines.every((line, index) => line === this.altPreviousLines[index])
    )
      return;
    const sizeChanged =
      enteringApplication || this.previousAppWidth !== width || this.previousAppHeight !== height;
    this.paintAlternateScreenViewport(lines, this.altPreviousLines, height, sizeChanged);
    this.previousAppWidth = width;
    this.previousAppHeight = height;
    this.altPreviousLines = lines;
  }

  private doRender(): void {
    if (!this.performanceMetrics.enabled) {
      this.renderNow();
      return;
    }
    const startedAt = performance.now();
    try {
      this.renderNow();
    } finally {
      const elapsed = performance.now() - startedAt;
      this.performanceMetrics.renderCount += 1;
      this.performanceMetrics.totalRenderMs += elapsed;
      this.performanceMetrics.maxRenderMs = Math.max(this.performanceMetrics.maxRenderMs, elapsed);
      if (elapsed >= TUI.MIN_RENDER_INTERVAL_MS) {
        this.performanceMetrics.slowRenderCount += 1;
      }
    }
  }

  private renderNow(): void {
    if (this.lifecycle !== "running") return;
    const width = this.terminal.columns;
    const height = this.terminal.rows;
    const fullscreen = this.getTopmostVisibleFullscreenOverlay();
    if (fullscreen !== undefined) {
      this.renderFullscreenOverlay(fullscreen, width, height);
      return;
    }
    if (this.applicationViewport) {
      this.renderApplicationViewport(width, height);
      return;
    }
    if (this.altScreenActive) {
      this.restorePointerTracking([]);
      this.terminal.write("\x1b[?1049l");
      this.altScreenActive = false;
      this.altPreviousLines = [];
    }
    this.alternateScreenSurface = undefined;
    const widthChanged = this.previousWidth !== 0 && this.previousWidth !== width;
    const heightChanged = this.previousHeight !== 0 && this.previousHeight !== height;
    const previousBufferLength =
      this.previousHeight > 0 ? this.previousViewportTop + this.previousHeight : height;
    let prevViewportTop = heightChanged
      ? Math.max(0, previousBufferLength - height)
      : this.previousViewportTop;
    let viewportTop = prevViewportTop;
    let hardwareCursorRow = this.hardwareCursorRow;
    const computeLineDiff = (targetRow: number): number => {
      const currentScreenRow = hardwareCursorRow - prevViewportTop;
      const targetScreenRow = targetRow - viewportTop;
      return targetScreenRow - currentScreenRow;
    };

    // Regions and pixels are produced by one frame traversal. Pointer routing
    // never guesses a component's layout after this point.
    const regionCollector = new RegionCollector();
    let newLines = this.renderFrame(width, height, regionCollector);
    let pointerCoverage: readonly PointerCoverage[] = [];
    let pointerOverlayBounds: readonly PointerOverlayBounds[] = [];

    // Composite overlays into the rendered lines (before differential compare)
    if (this.overlayStack.length > 0) {
      const composite = this.compositeOverlays(newLines, width, height, regionCollector);
      newLines = composite.lines;
      pointerCoverage = composite.coverage;
      pointerOverlayBounds = composite.overlayBounds;
    }
    // Extract cursor position before applying line resets (marker must be found first)
    const cursorPos = this.extractCursorPosition(newLines, height);
    newLines = this.applyTextSelectionBanner(newLines, width, height);
    this.publishPointerRegions(
      regionCollector.snapshot(),
      pointerCoverage,
      Math.max(0, newLines.length - height),
      this.textSelectionBannerRow,
      pointerOverlayBounds,
    );
    this.syncPointerTracking();

    if (this.linePainter !== undefined) {
      newLines = newLines.map((line) =>
        isImageLine(line) ? line : (this.linePainter?.(line, width) ?? line),
      );
    }
    newLines = this.applyLineResets(newLines);

    // Helper to clear scrollback and viewport and render all new lines
    const fullRender = (clear: boolean): void => {
      this.fullRedrawCount += 1;
      let buffer = "\x1b[?2026h"; // Begin synchronized output
      if (clear) {
        buffer += this.deleteKittyImages(this.previousKittyImageIds);
        buffer += "\x1b[2J\x1b[H\x1b[3J"; // Clear screen, home, then clear scrollback
      }
      for (let i = 0; i < newLines.length; i++) {
        if (i > 0) buffer += "\r\n";
        const line = newLines[i];
        const isImage = isImageLine(line);
        const imageReservedRows = isImage ? this.getKittyImageReservedRows(newLines, i) : 1;
        if (imageReservedRows > 1 && imageReservedRows <= height) {
          for (let row = 1; row < imageReservedRows; row++) {
            buffer += "\r\n";
          }
          buffer += `\x1b[${imageReservedRows - 1}A`;
          buffer += line;
          buffer += `\x1b[${imageReservedRows - 1}B`;
          i += imageReservedRows - 1;
          continue;
        }
        buffer += line;
      }
      buffer += "\x1b[?2026l"; // End synchronized output
      this.terminal.write(buffer);
      this.recordPerformanceFullRedraw();
      this.cursorRow = Math.max(0, newLines.length - 1);
      this.hardwareCursorRow = this.cursorRow;
      // Reset max lines when clearing, otherwise track growth
      if (clear) {
        this.maxLinesRendered = newLines.length;
      } else {
        this.maxLinesRendered = Math.max(this.maxLinesRendered, newLines.length);
      }
      const bufferLength = Math.max(height, newLines.length);
      this.previousViewportTop = Math.max(0, bufferLength - height);
      this.positionHardwareCursor(cursorPos, newLines.length);
      this.previousLines = newLines;
      this.previousKittyImageIds = this.collectKittyImageIds(newLines);
      this.previousWidth = width;
      this.previousHeight = height;
    };

    const debugRedraw = process.env.SYPI_DEBUG_REDRAW === "1";
    const logRedraw = (reason: string): void => {
      if (!debugRedraw) return;
      const logPath = path.join(this.logDirectory, "sypi-debug.log");
      const msg = `[${new Date().toISOString()}] fullRender: ${reason} (prev=${this.previousLines.length}, new=${newLines.length}, height=${height})\n`;
      try {
        writeCappedLog(logPath, msg, true);
      } catch (error) {
        this.reportDebugLogFailure(error);
      }
    };

    // First render - just output everything without clearing (assumes clean screen)
    if (this.previousLines.length === 0 && !widthChanged && !heightChanged) {
      logRedraw("first render");
      fullRender(false);
      return;
    }

    // Width changes always need a full re-render because wrapping changes.
    if (widthChanged) {
      logRedraw(`terminal width changed (${this.previousWidth} -> ${width})`);
      fullRender(true);
      return;
    }

    // Height changes normally need a full re-render to keep the visible viewport aligned,
    // but Termux changes height when the software keyboard shows or hides.
    // In that environment, a full redraw causes the entire history to replay on every toggle.
    if (heightChanged && !isTermuxSession()) {
      logRedraw(`terminal height changed (${this.previousHeight} -> ${height})`);
      fullRender(true);
      return;
    }

    // Content shrunk below the working area and no overlays - re-render to clear empty rows
    // (overlays need the padding, so only do this when no overlays are active)
    // Configurable via setClearOnShrink() or SYPI_CLEAR_ON_SHRINK=0 env var
    if (
      this.clearOnShrink &&
      newLines.length < this.maxLinesRendered &&
      this.overlayStack.length === 0
    ) {
      logRedraw(`clearOnShrink (maxLinesRendered=${this.maxLinesRendered})`);
      fullRender(true);
      return;
    }

    // Find first and last changed lines
    let firstChanged = -1;
    let lastChanged = -1;
    const maxLines = Math.max(newLines.length, this.previousLines.length);
    for (let i = 0; i < maxLines; i++) {
      const oldLine = i < this.previousLines.length ? this.previousLines[i] : "";
      const newLine = i < newLines.length ? newLines[i] : "";

      if (oldLine !== newLine) {
        if (firstChanged === -1) {
          firstChanged = i;
        }
        lastChanged = i;
      }
    }
    const appendedLines = newLines.length > this.previousLines.length;
    if (appendedLines) {
      if (firstChanged === -1) {
        firstChanged = this.previousLines.length;
      }
      lastChanged = newLines.length - 1;
    }
    if (firstChanged !== -1) {
      const expandedRange = this.expandChangedRangeForKittyImages(
        firstChanged,
        lastChanged,
        newLines,
      );
      firstChanged = expandedRange.firstChanged;
      lastChanged = expandedRange.lastChanged;
    }
    const appendStart =
      appendedLines && firstChanged === this.previousLines.length && firstChanged > 0;

    // No changes - but still need to update hardware cursor position if it moved
    if (firstChanged === -1) {
      this.positionHardwareCursor(cursorPos, newLines.length);
      this.previousViewportTop = prevViewportTop;
      this.previousHeight = height;
      return;
    }

    // All changes are in deleted lines (nothing to render, just clear)
    if (firstChanged >= newLines.length) {
      if (this.previousLines.length > newLines.length) {
        let buffer = "\x1b[?2026h";
        buffer += this.deleteChangedKittyImages(firstChanged, lastChanged);
        // Move to end of new content (clamp to 0 for empty content)
        const targetRow = Math.max(0, newLines.length - 1);
        if (targetRow < prevViewportTop) {
          logRedraw(`deleted lines moved viewport up (${targetRow} < ${prevViewportTop})`);
          fullRender(true);
          return;
        }
        const lineDiff = computeLineDiff(targetRow);
        if (lineDiff > 0) buffer += `\x1b[${lineDiff}B`;
        else if (lineDiff < 0) buffer += `\x1b[${-lineDiff}A`;
        buffer += "\r";
        // Clear extra lines without scrolling
        const extraLines = this.previousLines.length - newLines.length;
        if (extraLines > height) {
          logRedraw(`extraLines > height (${extraLines} > ${height})`);
          fullRender(true);
          return;
        }
        const clearStartOffset = newLines.length === 0 ? 0 : 1;
        if (extraLines > 0 && clearStartOffset > 0) {
          buffer += `\x1b[${clearStartOffset}B`;
        }
        for (let i = 0; i < extraLines; i++) {
          buffer += "\r\x1b[2K";
          if (i < extraLines - 1) buffer += "\x1b[1B";
        }
        const moveBack = Math.max(0, extraLines - 1 + clearStartOffset);
        if (moveBack > 0) {
          buffer += `\x1b[${moveBack}A`;
        }
        buffer += "\x1b[?2026l";
        this.terminal.write(buffer);
        this.cursorRow = targetRow;
        this.hardwareCursorRow = targetRow;
      }
      this.positionHardwareCursor(cursorPos, newLines.length);
      this.previousLines = newLines;
      this.previousKittyImageIds = this.collectKittyImageIds(newLines);
      this.previousWidth = width;
      this.previousHeight = height;
      this.previousViewportTop = prevViewportTop;
      return;
    }

    // Differential rendering can only touch what was actually visible.
    // If the first changed line is above the previous viewport, we need a full redraw.
    if (firstChanged < prevViewportTop) {
      logRedraw(`firstChanged < viewportTop (${firstChanged} < ${prevViewportTop})`);
      fullRender(true);
      return;
    }

    // Render from first changed line to end
    // Build buffer with all updates wrapped in synchronized output
    let buffer = "\x1b[?2026h"; // Begin synchronized output
    buffer += this.deleteChangedKittyImages(firstChanged, lastChanged);
    const prevViewportBottom = prevViewportTop + height - 1;
    const moveTargetRow = appendStart ? firstChanged - 1 : firstChanged;
    if (moveTargetRow > prevViewportBottom) {
      const currentScreenRow = Math.max(
        0,
        Math.min(height - 1, hardwareCursorRow - prevViewportTop),
      );
      const moveToBottom = height - 1 - currentScreenRow;
      if (moveToBottom > 0) {
        buffer += `\x1b[${moveToBottom}B`;
      }
      const scroll = moveTargetRow - prevViewportBottom;
      buffer += "\r\n".repeat(scroll);
      prevViewportTop += scroll;
      viewportTop += scroll;
      hardwareCursorRow = moveTargetRow;
    }

    // Move cursor to first changed line (use hardwareCursorRow for actual position)
    const lineDiff = computeLineDiff(moveTargetRow);
    if (lineDiff > 0) {
      buffer += `\x1b[${lineDiff}B`; // Move down
    } else if (lineDiff < 0) {
      buffer += `\x1b[${-lineDiff}A`; // Move up
    }

    buffer += appendStart ? "\r\n" : "\r"; // Move to column 0

    // Only render changed lines (firstChanged to lastChanged), not all lines to end
    // This reduces flicker when only a single line changes (e.g., spinner animation)
    const renderEnd = Math.min(lastChanged, newLines.length - 1);
    for (let i = firstChanged; i <= renderEnd; i++) {
      if (i > firstChanged) buffer += "\r\n";
      const line = newLines[i];
      const isImage = isImageLine(line);
      const imageReservedRows = isImage
        ? this.getKittyImageReservedRows(newLines, i, renderEnd)
        : 1;
      if (imageReservedRows > 1) {
        const imageStartScreenRow = i - viewportTop;
        if (imageStartScreenRow < 0 || imageStartScreenRow + imageReservedRows > height) {
          logRedraw(
            `kitty image pre-clear would scroll (${imageStartScreenRow} + ${imageReservedRows} > ${height})`,
          );
          fullRender(true);
          return;
        }

        buffer += "\x1b[2K";
        for (let row = 1; row < imageReservedRows; row++) {
          buffer += "\r\n\x1b[2K";
        }
        buffer += `\x1b[${imageReservedRows - 1}A`;
        buffer += line;
        buffer += `\x1b[${imageReservedRows - 1}B`;
        i += imageReservedRows - 1;
        continue;
      }

      buffer += "\x1b[2K"; // Clear current line
      if (!isImage && visibleWidth(line) > width) {
        const crashLogPath = path.join(this.logDirectory, "sypi-crash.log");
        const crashData = [
          `Crash at ${new Date().toISOString()}`,
          `Terminal width: ${width}`,
          `Line ${i} visible width: ${visibleWidth(line)}`,
          "",
          "=== All rendered lines ===",
          ...newLines.map((l, idx) => `[${idx}] (w=${visibleWidth(l)}) ${l}`),
          "",
        ].join("\n");
        let crashLogStatus: string;
        try {
          writeCappedLog(crashLogPath, crashData, false);
          crashLogStatus = `debug log written to: ${crashLogPath}`;
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          crashLogStatus = `debug log unavailable: ${detail}`;
        }

        // Clean up terminal state before throwing
        this.stop();

        const errorMsg = [
          `rendered line ${i} exceeds terminal width (${visibleWidth(line)} > ${width}).`,
          "",
          "this is likely caused by a custom TUI component not truncating its output.",
          "use visibleWidth() to measure and truncateToWidth() to truncate lines.",
          "",
          crashLogStatus,
        ].join("\n");
        throw new Error(errorMsg);
      }
      buffer += line;
    }

    // Track where cursor ended up after rendering
    let finalCursorRow = renderEnd;

    // If we had more lines before, clear them and move cursor back
    if (this.previousLines.length > newLines.length) {
      // Move to end of new content first if we stopped before it
      if (renderEnd < newLines.length - 1) {
        const moveDown = newLines.length - 1 - renderEnd;
        buffer += `\x1b[${moveDown}B`;
        finalCursorRow = newLines.length - 1;
      }
      const extraLines = this.previousLines.length - newLines.length;
      buffer += "\r\n\x1b[2K".repeat(extraLines);
      // Move cursor back to end of new content
      buffer += `\x1b[${extraLines}A`;
    }

    buffer += "\x1b[?2026l"; // End synchronized output

    if (process.env.SYPI_TUI_DEBUG === "1") {
      const debugPath = path.join(this.logDirectory, "sypi-tui-debug.log");
      const debugData = [
        `firstChanged: ${firstChanged}`,
        `viewportTop: ${viewportTop}`,
        `cursorRow: ${this.cursorRow}`,
        `height: ${height}`,
        `lineDiff: ${lineDiff}`,
        `hardwareCursorRow: ${hardwareCursorRow}`,
        `renderEnd: ${renderEnd}`,
        `finalCursorRow: ${finalCursorRow}`,
        `cursorPos: ${JSON.stringify(cursorPos)}`,
        `newLines.length: ${newLines.length}`,
        `previousLines.length: ${this.previousLines.length}`,
        "",
        "=== newLines ===",
        JSON.stringify(newLines, null, 2),
        "",
        "=== previousLines ===",
        JSON.stringify(this.previousLines, null, 2),
        "",
        "=== buffer ===",
        JSON.stringify(buffer),
      ].join("\n");
      try {
        writeCappedLog(debugPath, debugData, false);
      } catch (error) {
        this.reportDebugLogFailure(error);
      }
    }

    // Write entire buffer at once
    this.terminal.write(buffer);

    // Track cursor position for next render
    // cursorRow tracks end of content (for viewport calculation)
    // hardwareCursorRow tracks actual terminal cursor position (for movement)
    this.cursorRow = Math.max(0, newLines.length - 1);
    this.hardwareCursorRow = finalCursorRow;
    // Track terminal's working area (grows but doesn't shrink unless cleared)
    this.maxLinesRendered = Math.max(this.maxLinesRendered, newLines.length);
    this.previousViewportTop = Math.max(prevViewportTop, finalCursorRow - height + 1);

    // Position hardware cursor for IME
    this.positionHardwareCursor(cursorPos, newLines.length);

    this.previousLines = newLines;
    this.previousKittyImageIds = this.collectKittyImageIds(newLines);
    this.previousWidth = width;
    this.previousHeight = height;
  }

  /**
   * Position the hardware cursor for IME candidate window.
   * @param cursorPos The cursor position extracted from rendered output, or null
   * @param totalLines Total number of rendered lines
   */
  private positionHardwareCursor(
    cursorPos: { row: number; col: number } | null,
    totalLines: number,
  ): void {
    if (!cursorPos || totalLines <= 0) {
      this.terminal.hideCursor();
      return;
    }

    // Clamp cursor position to valid range
    const targetRow = Math.max(0, Math.min(cursorPos.row, totalLines - 1));
    const targetCol = Math.max(0, cursorPos.col);

    // Move cursor from current position to target
    const rowDelta = targetRow - this.hardwareCursorRow;
    let buffer = "";
    if (rowDelta > 0) {
      buffer += `\x1b[${rowDelta}B`; // Move down
    } else if (rowDelta < 0) {
      buffer += `\x1b[${-rowDelta}A`; // Move up
    }
    // Move to absolute column (1-indexed)
    buffer += `\x1b[${targetCol + 1}G`;

    if (buffer) {
      this.terminal.write(buffer);
    }

    this.hardwareCursorRow = targetRow;
    if (this.showHardwareCursor) {
      this.terminal.showCursor();
    } else {
      this.terminal.hideCursor();
    }
  }

  /**
   * Query the terminal's default background color with OSC 11 (`ESC ] 11 ; ? BEL`).
   * @param timeoutMs Query timeout in milliseconds.
   * @returns Promise containing the parsed RGB color, or undefined if it times out or fails to parse.
   */
  queryTerminalBackgroundColor({
    timeoutMs,
  }: {
    timeoutMs: number;
  }): Promise<RgbColor | undefined> {
    if (this.lifecycle !== "running") return Promise.resolve(undefined);

    let resolveQuery!: (rgb: RgbColor | undefined) => void;
    const promise = new Promise<RgbColor | undefined>((resolve) => {
      resolveQuery = resolve;
    });

    let settled = false;
    const query: PendingOsc11BackgroundQuery = {
      timer: undefined,
      settle: (rgb) => {
        if (settled) return;
        settled = true;
        if (query.timer) clearTimeout(query.timer);
        query.timer = undefined;
        this.pendingTerminalQueryCancels.delete(cancel);
        resolveQuery(rgb);
      },
    };
    const cancel = (): void => {
      query.settle(undefined);
      const index = this.pendingOsc11BackgroundQueries.indexOf(query);
      if (index !== -1) this.pendingOsc11BackgroundQueries.splice(index, 1);
      this.pendingOsc11BackgroundReplies = this.pendingOsc11BackgroundQueries.length;
    };

    query.timer = setTimeout(() => query.settle(undefined), timeoutMs);
    this.pendingOsc11BackgroundQueries.push(query);
    this.pendingOsc11BackgroundReplies = this.pendingOsc11BackgroundQueries.length;
    this.pendingTerminalQueryCancels.add(cancel);
    this.terminal.write("\x1b]11;?\x07");
    return promise;
  }

  /**
   * Query the terminal's color-scheme preference with DSR (`CSI ? 996 n`).
   * Terminals that support the color palette notification protocol reply with
   * `CSI ? 997 ; 1 n` for dark or `CSI ? 997 ; 2 n` for light.
   */
  queryTerminalColorScheme({
    timeoutMs,
  }: {
    timeoutMs: number;
  }): Promise<TerminalColorScheme | undefined> {
    if (this.lifecycle !== "running") return Promise.resolve(undefined);

    let resolveScheme!: (scheme: TerminalColorScheme | undefined) => void;
    const promise = new Promise<TerminalColorScheme | undefined>((resolve) => {
      resolveScheme = resolve;
    });

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    const cancel = (): void => settle(undefined);
    const settle = (scheme: TerminalColorScheme | undefined) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      unsubscribe?.();
      this.pendingTerminalQueryCancels.delete(cancel);
      resolveScheme(scheme);
    };

    unsubscribe = this.onTerminalColorSchemeChange(settle);
    timer = setTimeout(cancel, timeoutMs);
    this.pendingTerminalQueryCancels.add(cancel);
    this.terminal.write("\x1b[?996n");
    return promise;
  }
}
