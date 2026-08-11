import { type Component, Loader, type TUI } from "@synthryn/sypi-tui";
import type { WorkingIndicatorOptions } from "../../../core/extensions/index.ts";
import { theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { keyText } from "./keybinding-hints.ts";
import { MotionRuntime, RETRY_COUNTDOWN_MOTION, STATUS_MOTION } from "../motion-runtime.ts";

export type StatusIndicatorKind = "working" | "retry" | "compaction" | "branchSummary";

const WORKING_HIGHLIGHT_WIDTH = 3;

function renderWorkingMessage(message: string, frame: number): string {
  const characters = Array.from(message);
  if (characters.length === 0) return theme.fg("muted", message);
  const travel = characters.length + WORKING_HIGHLIGHT_WIDTH + 2;
  const cycle = Math.max(2, (travel - 1) * 2);
  const phase = ((frame % cycle) + cycle) % cycle;
  const distance = phase <= travel - 1 ? phase : cycle - phase;
  const start = distance - WORKING_HIGHLIGHT_WIDTH;
  let rendered = "";
  let index = 0;
  while (index < characters.length) {
    const highlighted = index >= start && index < start + WORKING_HIGHLIGHT_WIDTH;
    let end = index + 1;
    while (
      end < characters.length &&
      (end >= start && end < start + WORKING_HIGHLIGHT_WIDTH) === highlighted
    ) {
      end += 1;
    }
    const chunk = characters.slice(index, end).join("");
    rendered += highlighted
      ? theme.getColorMode() === "none"
        ? chunk.toUpperCase()
        : theme.inverse(theme.bold(theme.fg("text", chunk.toUpperCase())))
      : theme.fg("muted", chunk);
    index = end;
  }
  return rendered;
}

export class StatusIndicator extends Loader {
  readonly kind: StatusIndicatorKind;
  protected readonly motionRuntime: MotionRuntime;

  constructor(
    kind: StatusIndicatorKind,
    ui: TUI,
    spinnerColorFn: (str: string) => string,
    messageColorFn: (str: string) => string,
    message: string,
    indicator?: WorkingIndicatorOptions,
    motion: MotionRuntime = new MotionRuntime("full"),
  ) {
    super(ui, spinnerColorFn, messageColorFn, message, indicator, motion.loader(STATUS_MOTION));
    this.kind = kind;
    this.motionRuntime = motion;
  }

  dispose(): void {
    this.stop();
  }
}

export class WorkingStatusIndicator extends StatusIndicator {
  constructor(
    ui: TUI,
    message: string,
    indicator?: WorkingIndicatorOptions,
    motion?: MotionRuntime,
  ) {
    super(
      "working",
      ui,
      (spinner) => theme.fg("accent", spinner),
      (text) => theme.fg("muted", text),
      message,
      indicator,
      motion,
    );
    this.setMessageRenderer(renderWorkingMessage);
  }
}

export class RetryStatusIndicator extends StatusIndicator {
  private countdown: CountdownTimer | undefined;

  constructor(
    ui: TUI,
    attempt: number,
    maxAttempts: number,
    delayMs: number,
    motion?: MotionRuntime,
  ) {
    const retryMessage = (seconds: number) =>
      `retrying (${attempt}/${maxAttempts}) in ${seconds}s … (${keyText("app.interrupt")} to cancel)`;
    super(
      "retry",
      ui,
      (spinner) => theme.fg("warning", spinner),
      (text) => theme.fg("muted", text),
      retryMessage(Math.ceil(delayMs / 1000)),
      undefined,
      motion,
    );
    this.countdown = new CountdownTimer(
      delayMs,
      ui,
      (seconds) => {
        this.setMessage(retryMessage(seconds));
      },
      () => {
        this.countdown = undefined;
      },
      this.motionRuntime,
      RETRY_COUNTDOWN_MOTION,
    );
  }

  override dispose(): void {
    this.countdown?.dispose();
    this.countdown = undefined;
    super.dispose();
  }
}

export type CompactionStatusReason = "manual" | "threshold" | "overflow";

export class CompactionStatusIndicator extends StatusIndicator {
  constructor(ui: TUI, reason: CompactionStatusReason, motion?: MotionRuntime) {
    const cancelHint = `(${keyText("app.interrupt")} to cancel)`;
    const label =
      reason === "manual"
        ? `compacting context … ${cancelHint}`
        : `${reason === "overflow" ? "context overflow detected, " : ""}auto-compacting … ${cancelHint}`;
    super(
      "compaction",
      ui,
      (spinner) => theme.fg("accent", spinner),
      (text) => theme.fg("muted", text),
      label,
      undefined,
      motion,
    );
  }
}

export class BranchSummaryStatusIndicator extends StatusIndicator {
  constructor(ui: TUI, motion?: MotionRuntime) {
    super(
      "branchSummary",
      ui,
      (spinner) => theme.fg("accent", spinner),
      (text) => theme.fg("muted", text),
      `summarizing branch … (${keyText("app.interrupt")} to cancel)`,
      undefined,
      motion,
    );
  }
}

export class IdleStatus implements Component {
  invalidate(): void {}

  render(width: number): string[] {
    const emptyLine = " ".repeat(width);
    return [emptyLine, emptyLine];
  }
}
