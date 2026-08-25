import {
  type CancelClaim,
  type Component,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { stripAnsi } from "../../utils/ansi.ts";

export type NoticeLevel = "info" | "success" | "warning" | "error";

export type NoticeLifetime =
  | { readonly kind: "transient"; readonly durationMs: number }
  | { readonly kind: "pinned" };

export interface NoticeAction {
  readonly id: string;
  readonly label: string;
  /** Actions dismiss their notice unless the caller keeps it explicitly. */
  readonly dismissOnInvoke?: boolean;
}

export interface Notice {
  readonly id: string;
  readonly level: NoticeLevel;
  readonly message: string;
  readonly detail?: string;
  readonly action?: NoticeAction;
  readonly lifetime: NoticeLifetime;
}

export interface NoticeUpdate {
  readonly level?: NoticeLevel;
  readonly message?: string;
  readonly detail?: string | null;
  readonly action?: NoticeAction | null;
  readonly lifetime?: NoticeLifetime;
}

export interface NoticeSnapshot extends Notice {
  readonly count: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt?: number;
}

export interface NoticeTimer {
  cancel(): void;
}

export interface NoticeScheduler {
  setTimeout(callback: () => void, delayMs: number): NoticeTimer;
  clearTimeout(timer: NoticeTimer): void;
}

export interface NoticeClock {
  now(): number;
}

export type NoticeStackColor = "accent" | "success" | "warning" | "error" | "muted" | "dim";

export interface NoticeStackTheme {
  fg(color: NoticeStackColor, text: string): string;
  surfaceFor(surface: "panel", text: string, width?: number): string;
}

export interface NoticeStackHost {
  requestRender(): void;
}

export interface NoticeStackOptions {
  readonly theme: NoticeStackTheme;
  readonly clock?: NoticeClock;
  readonly scheduler?: NoticeScheduler;
  readonly maxVisible?: number;
  readonly showHints?: boolean;
  readonly onAction?: (notice: NoticeSnapshot, action: NoticeAction) => void;
}

interface StoredNotice {
  readonly key: number;
  readonly id: string;
  level: NoticeLevel;
  message: string;
  detail: string | undefined;
  action: NoticeAction | undefined;
  lifetime: NoticeLifetime;
  count: number;
  readonly createdAt: number;
  updatedAt: number;
  expiresAt: number | undefined;
  order: number;
}

interface ScheduledExpiry {
  readonly generation: number;
  readonly timer: NoticeTimer;
}

interface HintLayout {
  readonly actionText: string | undefined;
  readonly dismissText: string;
  readonly separator: string;
}

interface SummaryLayout {
  readonly line: string;
  readonly actionColumn: number | undefined;
  readonly actionWidth: number;
  readonly dismissColumn: number;
  readonly dismissWidth: number;
}

const DEFAULT_MAX_VISIBLE = 3;
const LEVEL_COLORS = {
  info: "accent",
  success: "success",
  warning: "warning",
  error: "error",
} as const satisfies Readonly<Record<NoticeLevel, NoticeStackColor>>;

const systemClock: NoticeClock = { now: () => Date.now() };
const systemScheduler: NoticeScheduler = {
  setTimeout: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    return { cancel: () => clearTimeout(handle) };
  },
  clearTimeout: (timer) => timer.cancel(),
};

function normalizeDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function positiveWholeNumber(value: number, name: string): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

function durationMs(lifetime: NoticeLifetime): number | undefined {
  if (lifetime.kind === "pinned") return undefined;
  const duration = lifetime.durationMs;
  if (!Number.isFinite(duration) || !Number.isInteger(duration) || duration < 0) {
    throw new RangeError("notice duration must be a non-negative integer");
  }
  return duration;
}

function nonEmpty(value: string, name: string): string {
  if (value.trim() === "") throw new RangeError(`${name} must not be empty`);
  return value;
}

function cloneAction(action: NoticeAction | undefined): NoticeAction | undefined {
  if (action === undefined) return undefined;
  nonEmpty(sanitizeText(action.label), "notice action label");
  return {
    id: nonEmpty(action.id, "notice action id"),
    label: action.label,
    ...(action.dismissOnInvoke === undefined ? {} : { dismissOnInvoke: action.dismissOnInvoke }),
  };
}

function cloneLifetime(lifetime: NoticeLifetime): NoticeLifetime {
  const duration = durationMs(lifetime);
  return duration === undefined ? { kind: "pinned" } : { kind: "transient", durationMs: duration };
}

function sanitizeText(value: string): string {
  return stripAnsi(value)
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function snapshotOf(notice: StoredNotice): NoticeSnapshot {
  const action = cloneAction(notice.action);
  return {
    id: notice.id,
    level: notice.level,
    message: notice.message,
    ...(notice.detail === undefined ? {} : { detail: notice.detail }),
    ...(action === undefined ? {} : { action }),
    lifetime: cloneLifetime(notice.lifetime),
    count: notice.count,
    createdAt: notice.createdAt,
    updatedAt: notice.updatedAt,
    ...(notice.expiresAt === undefined ? {} : { expiresAt: notice.expiresAt }),
  };
}

function hintCandidates(action: NoticeAction | undefined): readonly HintLayout[] {
  if (action === undefined) {
    return [
      { actionText: undefined, dismissText: "d dismiss", separator: "" },
      { actionText: undefined, dismissText: "d", separator: "" },
    ];
  }
  const label = sanitizeText(action.label);
  return [
    { actionText: `a ${label}`, dismissText: "d dismiss", separator: " · " },
    { actionText: "a action", dismissText: "d dismiss", separator: " · " },
    { actionText: "a", dismissText: "d dismiss", separator: " · " },
    { actionText: "a", dismissText: "d", separator: " · " },
    { actionText: undefined, dismissText: "d", separator: "" },
  ];
}

function hintWidth(hint: HintLayout): number {
  return (
    (hint.actionText === undefined ? 0 : visibleWidth(hint.actionText)) +
    (hint.actionText === undefined ? 0 : visibleWidth(hint.separator)) +
    visibleWidth(hint.dismissText)
  );
}

/** Ordered, deduplicating notices with deterministic lifetime and input boundaries. */
export class NoticeStack implements Component {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;

  private readonly host: NoticeStackHost;
  private readonly theme: NoticeStackTheme;
  private readonly clock: NoticeClock;
  private readonly scheduler: NoticeScheduler;
  private readonly maxVisible: number;
  private readonly showHints: boolean;
  private readonly onAction: NoticeStackOptions["onAction"];
  private readonly notices = new Map<string, StoredNotice>();
  private readonly expiries = new Map<string, ScheduledExpiry>();
  private nextKey = 0;
  private nextOrder = 0;
  private nextTimerGeneration = 0;
  private disposed = false;

  constructor(host: NoticeStackHost, options: NoticeStackOptions) {
    this.host = host;
    this.theme = options.theme;
    this.clock = options.clock ?? systemClock;
    this.scheduler = options.scheduler ?? systemScheduler;
    this.maxVisible = positiveWholeNumber(options.maxVisible ?? DEFAULT_MAX_VISIBLE, "maxVisible");
    this.showHints = options.showHints ?? true;
    this.onAction = options.onAction;
    this.inputLayer = {
      pointerPolicy: "click-only",
      handleInput: (event) => this.handleTypedInput(event),
    };
    this.cancelClaim = {
      rung: "focused-layer",
      isActive: () => !this.disposed && this.notices.size > 0,
      settle: () => this.dismissNewest(),
    };
  }

  get pointerPolicy(): PointerPolicy {
    return this.inputLayer.pointerPolicy;
  }

  /** Add a notice, or deduplicate an existing stable id and move it to the top. */
  add(notice: Notice): void {
    if (this.disposed) return;
    const id = nonEmpty(notice.id, "notice id");
    nonEmpty(sanitizeText(notice.message), "notice message");
    const now = this.clock.now();
    const existing = this.notices.get(id);
    const stored: StoredNotice = {
      key: existing?.key ?? this.nextKey++,
      id,
      level: notice.level,
      message: notice.message,
      detail: notice.detail,
      action: cloneAction(notice.action),
      lifetime: cloneLifetime(notice.lifetime),
      count: (existing?.count ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: undefined,
      order: this.nextOrder++,
    };
    this.notices.set(id, stored);
    this.scheduleExpiry(stored);
    this.host.requestRender();
  }

  /** Update one notice without incrementing its deduplication count. */
  update(id: string, patch: NoticeUpdate): boolean {
    if (this.disposed) return false;
    const notice = this.notices.get(id);
    if (notice === undefined) return false;
    if (patch.message !== undefined) {
      nonEmpty(sanitizeText(patch.message), "notice message");
      notice.message = patch.message;
    }
    if (patch.level !== undefined) notice.level = patch.level;
    if (patch.detail !== undefined) notice.detail = patch.detail ?? undefined;
    if (patch.action !== undefined) notice.action = cloneAction(patch.action ?? undefined);
    if (patch.lifetime !== undefined) notice.lifetime = cloneLifetime(patch.lifetime);
    notice.updatedAt = this.clock.now();
    notice.order = this.nextOrder++;
    this.scheduleExpiry(notice);
    this.host.requestRender();
    return true;
  }

  dismiss(id: string): boolean {
    if (this.disposed) return false;
    return this.remove(id, true);
  }

  clear(): void {
    if (this.disposed || this.notices.size === 0) return;
    for (const id of this.notices.keys()) this.cancelExpiry(id);
    this.notices.clear();
    this.host.requestRender();
  }

  snapshot(): readonly NoticeSnapshot[] {
    return this.orderedNotices().map(snapshotOf);
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    if (data === "d" || data === "\x7f" || data === "\x1b") {
      this.dismissNewest();
    } else if (data === "a" || data === "\r" || data === "\n") {
      this.activateNewest();
    }
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(width, undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(width, normalizeDimension(rows), context);
  }

  invalidate(): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const id of this.notices.keys()) this.cancelExpiry(id);
    this.notices.clear();
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private orderedNotices(): StoredNotice[] {
    return [...this.notices.values()].toSorted((left, right) => right.order - left.order);
  }

  private dismissNewest(): void {
    const newest = this.orderedNotices()[0];
    if (newest !== undefined) this.remove(newest.id, true);
  }

  private activateNewest(): void {
    const newest = this.orderedNotices().find((notice) => notice.action !== undefined);
    if (newest !== undefined) this.activate(newest.id);
  }

  private activate(id: string): void {
    if (this.disposed) return;
    const notice = this.notices.get(id);
    const action = notice?.action;
    if (notice === undefined || action === undefined) return;
    const snapshot = snapshotOf(notice);
    if (action.dismissOnInvoke !== false) this.remove(id, true);
    this.onAction?.(snapshot, cloneAction(action) ?? action);
  }

  private remove(id: string, requestRender: boolean): boolean {
    const existed = this.notices.delete(id);
    if (!existed) return false;
    this.cancelExpiry(id);
    if (requestRender && !this.disposed) this.host.requestRender();
    return true;
  }

  private scheduleExpiry(notice: StoredNotice): void {
    this.cancelExpiry(notice.id);
    const duration = durationMs(notice.lifetime);
    if (duration === undefined) {
      notice.expiresAt = undefined;
      return;
    }
    notice.expiresAt = this.clock.now() + duration;
    this.scheduleRemaining(notice, duration);
  }

  private scheduleRemaining(notice: StoredNotice, delayMs: number): void {
    const generation = this.nextTimerGeneration++;
    const timer = this.scheduler.setTimeout(() => {
      const scheduled = this.expiries.get(notice.id);
      const current = this.notices.get(notice.id);
      if (
        this.disposed ||
        scheduled?.generation !== generation ||
        current !== notice ||
        current.expiresAt === undefined
      ) {
        return;
      }
      this.expiries.delete(notice.id);
      const remaining = current.expiresAt - this.clock.now();
      if (remaining > 0) {
        this.scheduleRemaining(current, remaining);
        return;
      }
      this.remove(notice.id, true);
    }, delayMs);
    this.expiries.set(notice.id, { generation, timer });
  }

  private cancelExpiry(id: string): void {
    const scheduled = this.expiries.get(id);
    if (scheduled === undefined) return;
    this.expiries.delete(id);
    this.scheduler.clearTimeout(scheduled.timer);
  }

  private renderRows(
    rawWidth: number,
    rowLimit: number | undefined,
    context: RenderContext | undefined,
  ): string[] {
    if (this.disposed || this.notices.size === 0) return [];
    const width = normalizeDimension(rawWidth);
    const ordered = this.orderedNotices();
    const capped = Math.min(this.maxVisible, ordered.length);
    let visibleCount = capped;
    if (rowLimit !== undefined) {
      const hiddenByRows = ordered.length > Math.min(capped, rowLimit);
      const reserveOverflow = hiddenByRows && rowLimit > 1 ? 1 : 0;
      visibleCount = Math.min(capped, Math.max(1, rowLimit - reserveOverflow));
    }
    const visible = ordered.slice(0, visibleCount);
    const hiddenCount = ordered.length - visible.length;
    const overflowRows =
      hiddenCount > 0 && (rowLimit === undefined || rowLimit > visible.length) ? 1 : 0;
    let detailRows =
      rowLimit === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, rowLimit - visible.length - overflowRows);
    const lines: string[] = [];

    for (const notice of visible) {
      const summary = this.summaryLayout(notice, width);
      const row = lines.length;
      lines.push(this.theme.surfaceFor("panel", summary.line, width));
      this.publishRegions(notice, summary, row, context);
      const detail = sanitizeText(notice.detail ?? "");
      if (detail !== "" && detailRows > 0) {
        const line = truncateToWidth(
          `  ${this.theme.fg("muted", detail)}`,
          width,
          this.theme.fg("dim", "…"),
        );
        lines.push(this.theme.surfaceFor("panel", line, width));
        detailRows -= 1;
      }
    }

    if (overflowRows > 0) {
      const label = `+${hiddenCount} more ${hiddenCount === 1 ? "notice" : "notices"}`;
      const line = truncateToWidth(this.theme.fg("muted", label), width, this.theme.fg("dim", "…"));
      lines.push(this.theme.surfaceFor("panel", line, width));
    }
    return rowLimit === undefined ? lines : lines.slice(0, rowLimit);
  }

  private summaryLayout(notice: StoredNotice, width: number): SummaryLayout {
    const levelText = `[${notice.level}]`;
    const minimumMain = Math.min(width, visibleWidth(levelText));
    const candidates = this.showHints
      ? hintCandidates(notice.action)
      : [{ actionText: undefined, dismissText: "", separator: "" }];
    const availableHint = Math.max(1, width - minimumMain - 1);
    const hint =
      candidates.find((candidate) => hintWidth(candidate) <= availableHint) ??
      candidates[candidates.length - 1];
    if (hint === undefined) throw new Error("notice hint candidates must not be empty");

    const actionWidth = hint.actionText === undefined ? 0 : visibleWidth(hint.actionText);
    const dismissWidth = visibleWidth(hint.dismissText);
    const renderedHint = `${
      hint.actionText === undefined ? "" : this.theme.fg("accent", hint.actionText)
    }${hint.actionText === undefined ? "" : hint.separator}${this.theme.fg("muted", hint.dismissText)}`;
    const renderedHintWidth = hintWidth(hint);
    const outerSeparator = width > renderedHintWidth ? " " : "";
    const mainWidth = Math.max(0, width - renderedHintWidth - visibleWidth(outerSeparator));
    const count = notice.count > 1 ? this.theme.fg("muted", ` x${notice.count}`) : "";
    const message = sanitizeText(notice.message);
    const main = `${this.theme.fg(LEVEL_COLORS[notice.level], levelText)}${count}${
      message === "" ? "" : ` ${message}`
    }`;
    const fittedMain =
      mainWidth > 0 ? truncateToWidth(main, mainWidth, this.theme.fg("dim", "…")) : "";
    const separator = fittedMain === "" ? "" : outerSeparator;
    const hintColumn = visibleWidth(fittedMain) + visibleWidth(separator);
    const dismissColumn =
      hintColumn + actionWidth + (hint.actionText === undefined ? 0 : visibleWidth(hint.separator));
    return {
      line: truncateToWidth(`${fittedMain}${separator}${renderedHint}`, width, ""),
      actionColumn: hint.actionText === undefined ? undefined : hintColumn,
      actionWidth,
      dismissColumn,
      dismissWidth,
    };
  }

  private publishRegions(
    notice: StoredNotice,
    summary: SummaryLayout,
    row: number,
    context: RenderContext | undefined,
  ): void {
    if (context === undefined) return;
    if (summary.actionColumn !== undefined && notice.action !== undefined) {
      context.publish({
        id: `notice-${notice.key}-action`,
        column: summary.actionColumn,
        row,
        width: summary.actionWidth,
        height: 1,
        clickOnly: true,
        handlePointer: (intent) => this.handleActionPointer(notice.id, intent),
      });
    }
    if (summary.dismissWidth > 0) {
      context.publish({
        id: `notice-${notice.key}-dismiss`,
        column: summary.dismissColumn,
        row,
        width: summary.dismissWidth,
        height: 1,
        clickOnly: true,
        handlePointer: (intent) => this.handleDismissPointer(notice.id, intent),
      });
    }
  }

  private handleActionPointer(id: string, intent: PointerIntent): void {
    if (intent.copyMode === true) return;
    if (intent.kind === "activate") this.activate(id);
    else if (intent.kind === "dismiss") this.dismiss(id);
  }

  private handleDismissPointer(id: string, intent: PointerIntent): void {
    if (intent.copyMode === true) return;
    if (intent.kind === "activate" || intent.kind === "dismiss") this.dismiss(id);
  }
}
