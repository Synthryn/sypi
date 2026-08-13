import { type Component, type TUI, truncateToWidth } from "@synthryn/sypi-tui";
import { stripAnsi } from "../../../utils/ansi.ts";
import { theme, type ThemeColor } from "../theme/theme.ts";

export type NotificationLevel = "info" | "warning" | "error";

export interface NotificationHistoryEntry {
  readonly level: NotificationLevel;
  readonly message: string;
  readonly timestamp: number;
  readonly count: number;
}

export interface NotificationTimer {
  cancel(): void;
}

export interface NotificationScheduler {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): NotificationTimer;
  clearTimeout(timer: NotificationTimer): void;
}

export interface NotificationCenterOptions {
  readonly scheduler?: NotificationScheduler | undefined;
  readonly durations?: Partial<Readonly<Record<NotificationLevel, number>>> | undefined;
  readonly historyLimit?: number | undefined;
}

export const DEFAULT_NOTIFICATION_DURATIONS: Readonly<Record<NotificationLevel, number>> = {
  info: 3000,
  warning: 5000,
  error: 8000,
};

const DEFAULT_HISTORY_LIMIT = 100;
const LEVEL_COLORS = {
  info: "accent",
  warning: "warning",
  error: "error",
} satisfies Readonly<Record<NotificationLevel, ThemeColor>>;

const systemScheduler: NotificationScheduler = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    return { cancel: () => clearTimeout(timer) };
  },
  clearTimeout: (timer) => timer.cancel(),
};

interface VisibleNotice extends NotificationHistoryEntry {
  readonly sanitizedMessage: string;
}

function sanitizeMessage(message: string): string {
  return stripAnsi(message)
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function normalizeWidth(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

function validateWholeNumber(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

function sameVisibleNotice(
  previous: VisibleNotice | undefined,
  next: VisibleNotice | undefined,
): boolean {
  if (previous === undefined || next === undefined) return previous === next;
  return (
    previous.level === next.level &&
    previous.sanitizedMessage === next.sanitizedMessage &&
    previous.count === next.count
  );
}

function toHistoryEntry(notice: VisibleNotice): NotificationHistoryEntry {
  return {
    level: notice.level,
    message: notice.message,
    timestamp: notice.timestamp,
    count: notice.count,
  };
}

export class NotificationCenter implements Component {
  private readonly ui: Pick<TUI, "requestRender">;
  private readonly scheduler: NotificationScheduler;
  private readonly durations: Readonly<Record<NotificationLevel, number>>;
  private readonly historyLimit: number;
  private readonly history: NotificationHistoryEntry[] = [];
  private lastNotice: VisibleNotice | undefined;
  private visibleNotice: VisibleNotice | undefined;
  private timer: NotificationTimer | undefined;
  private timerGeneration = 0;
  private disposed = false;

  constructor(ui: Pick<TUI, "requestRender">, options: NotificationCenterOptions = {}) {
    this.ui = ui;
    this.scheduler = options.scheduler ?? systemScheduler;
    this.historyLimit = validateWholeNumber(
      options.historyLimit ?? DEFAULT_HISTORY_LIMIT,
      "historyLimit",
    );
    this.durations = {
      info: validateWholeNumber(
        options.durations?.info ?? DEFAULT_NOTIFICATION_DURATIONS.info,
        "info duration",
      ),
      warning: validateWholeNumber(
        options.durations?.warning ?? DEFAULT_NOTIFICATION_DURATIONS.warning,
        "warning duration",
      ),
      error: validateWholeNumber(
        options.durations?.error ?? DEFAULT_NOTIFICATION_DURATIONS.error,
        "error duration",
      ),
    };
  }

  publish(level: NotificationLevel, message: string): void {
    if (this.disposed) return;

    const previousVisible = this.visibleNotice;
    const timestamp = this.scheduler.now();
    const sanitizedMessage = sanitizeMessage(message);
    const previous = this.lastNotice;
    const next: VisibleNotice =
      previous?.level === level && previous.message === message
        ? { ...previous, timestamp, count: previous.count + 1 }
        : { level, message, sanitizedMessage, timestamp, count: 1 };

    if (previous === undefined || next.count === 1) {
      this.history.push(toHistoryEntry(next));
      if (this.history.length > this.historyLimit) {
        this.history.splice(0, this.history.length - this.historyLimit);
      }
    } else if (this.history.length > 0) {
      this.history[this.history.length - 1] = toHistoryEntry(next);
    }

    this.lastNotice = next;
    this.visibleNotice = next;
    this.scheduleDismiss(level);
    if (!sameVisibleNotice(previousVisible, next)) this.ui.requestRender();
  }

  snapshot(): readonly NotificationHistoryEntry[] {
    return this.history.map((entry) => ({
      level: entry.level,
      message: entry.message,
      timestamp: entry.timestamp,
      count: entry.count,
    }));
  }

  clear(): void {
    const wasVisible = this.visibleNotice !== undefined;
    this.cancelTimer();
    this.history.length = 0;
    this.lastNotice = undefined;
    this.visibleNotice = undefined;
    if (wasVisible && !this.disposed) this.ui.requestRender();
  }

  render(width: number): string[] {
    const notice = this.visibleNotice;
    if (notice === undefined) return [];

    const columns = normalizeWidth(width);
    const label = theme.fg(LEVEL_COLORS[notice.level], `[${notice.level}]`);
    const count = notice.count > 1 ? theme.fg("muted", ` x${notice.count}`) : "";
    const message = notice.sanitizedMessage === "" ? "" : ` ${notice.sanitizedMessage}`;
    const line = truncateToWidth(`${label}${count}${message}`, columns, theme.fg("dim", "..."));
    return [theme.surfaceFor("footer", line, columns)];
  }

  invalidate(): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelTimer();
    this.visibleNotice = undefined;
  }

  private scheduleDismiss(level: NotificationLevel): void {
    this.cancelTimer();
    const generation = this.timerGeneration;
    this.timer = this.scheduler.setTimeout(() => {
      if (
        this.disposed ||
        generation !== this.timerGeneration ||
        this.visibleNotice === undefined
      ) {
        return;
      }
      this.timer = undefined;
      this.visibleNotice = undefined;
      this.ui.requestRender();
    }, this.durations[level]);
  }

  private cancelTimer(): void {
    this.timerGeneration += 1;
    const timer = this.timer;
    this.timer = undefined;
    if (timer !== undefined) this.scheduler.clearTimeout(timer);
  }
}
