import { type Component, type RenderContext } from "@synthryn/sypi-tui";
import { NoticeStack } from "../../../core/tui/notice-stack.ts";
import { stripAnsi } from "../../../utils/ansi.ts";
import { theme } from "../theme/theme.ts";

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
const systemScheduler: NotificationScheduler = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    return { cancel: () => clearTimeout(timer) };
  },
  clearTimeout: (timer) => timer.cancel(),
};

interface VisibleNotice extends NotificationHistoryEntry {
  readonly stackId: string;
  readonly sanitizedMessage: string;
}

function sanitizeMessage(message: string): string {
  return stripAnsi(message)
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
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
  private readonly ui: { readonly requestRender: () => void };
  private readonly scheduler: NotificationScheduler;
  private readonly durations: Readonly<Record<NotificationLevel, number>>;
  private readonly historyLimit: number;
  private readonly history: NotificationHistoryEntry[] = [];
  private readonly stack: NoticeStack;
  private lastNotice: VisibleNotice | undefined;
  private visibleNotice: VisibleNotice | undefined;
  private nextNoticeId = 0;
  private suppressStackRender = false;
  private disposed = false;

  constructor(ui: { readonly requestRender: () => void }, options: NotificationCenterOptions = {}) {
    this.ui = ui;
    const scheduler = options.scheduler ?? systemScheduler;
    this.scheduler = scheduler;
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
    this.stack = new NoticeStack(
      {
        requestRender: (): void => {
          if (this.suppressStackRender) return;
          this.visibleNotice = undefined;
          this.lastNotice = undefined;
          this.ui.requestRender();
        },
      },
      {
        theme: {
          fg: (color, text): string => theme.fg(color, text),
          surfaceFor: (surface, text, width): string => theme.surfaceFor(surface, text, width),
        },
        clock: { now: (): number => scheduler.now() },
        scheduler: {
          setTimeout: (callback, delayMs): NotificationTimer =>
            scheduler.setTimeout(callback, delayMs),
          clearTimeout: (timer): void => scheduler.clearTimeout(timer),
        },
        maxVisible: 1,
        showHints: false,
      },
    );
  }

  publish(level: NotificationLevel, message: string): void {
    if (this.disposed) return;

    const previousVisible = this.visibleNotice;
    const timestamp = this.scheduler.now();
    const sanitizedMessage = sanitizeMessage(message);
    const previous = this.lastNotice;
    const same = previous?.level === level && previous.message === message;
    const next: VisibleNotice =
      same && previous !== undefined
        ? { ...previous, timestamp, count: previous.count + 1 }
        : {
            level,
            message,
            sanitizedMessage,
            timestamp,
            count: 1,
            stackId: `notification-${this.nextNoticeId++}`,
          };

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
    this.suppressStackRender = true;
    if (!same && previous !== undefined) this.stack.dismiss(previous.stackId);
    this.stack.add({
      id: next.stackId,
      level,
      message: sanitizedMessage === "" ? " " : message,
      lifetime: { kind: "transient", durationMs: this.durations[level] },
    });
    this.suppressStackRender = false;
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
    this.suppressStackRender = true;
    this.stack.clear();
    this.suppressStackRender = false;
    this.history.length = 0;
    this.lastNotice = undefined;
    this.visibleNotice = undefined;
    if (wasVisible && !this.disposed) this.ui.requestRender();
  }

  render(width: number, context?: RenderContext): string[] {
    if (this.visibleNotice === undefined) return [];
    return this.stack.render(width, context);
  }

  invalidate(): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stack.dispose();
    this.visibleNotice = undefined;
  }
}
