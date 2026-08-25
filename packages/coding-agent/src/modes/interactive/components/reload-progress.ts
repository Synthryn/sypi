import { type Component, type TUI } from "@synthryn/sypi-tui";
import { MotionRuntime, RELOAD_MOTION, type MotionLease } from "../motion-runtime.ts";
import { theme } from "../theme/theme.ts";

const LABEL = "reloading";
const MIN_TRACK_WIDTH = 8;
const MAX_TRACK_WIDTH = 28;

function pulseStart(frame: number, trackWidth: number, pulseWidth: number): number {
  const travel = trackWidth - pulseWidth;
  if (travel <= 0) return 0;
  const cycleLength = travel * 2;
  const phase = frame % cycleLength;
  return phase <= travel ? phase : cycleLength - phase;
}

function renderTrack(width: number, frame: number): string {
  const pulseWidth = Math.max(3, Math.floor(width / 4));
  const start = pulseStart(frame, width, pulseWidth);
  const end = width - start - pulseWidth;
  return [
    theme.fg("muted", "░".repeat(start)),
    theme.fg("accent", "█".repeat(pulseWidth)),
    theme.fg("muted", "░".repeat(end)),
  ].join("");
}

function renderCenteredLine(width: number, frame: number): string {
  const availableTrackWidth = width - LABEL.length - 1;
  if (availableTrackWidth < MIN_TRACK_WIDTH) {
    const visibleLabel = LABEL.slice(0, width);
    const left = Math.floor((width - visibleLabel.length) / 2);
    return `${" ".repeat(left)}${theme.fg("muted", visibleLabel)}${" ".repeat(width - left - visibleLabel.length)}`;
  }

  const trackWidth = Math.min(MAX_TRACK_WIDTH, availableTrackWidth);
  const contentWidth = LABEL.length + 1 + trackWidth;
  const left = Math.floor((width - contentWidth) / 2);
  const right = width - left - contentWidth;
  return `${" ".repeat(left)}${theme.fg("muted", LABEL)} ${renderTrack(trackWidth, frame)}${" ".repeat(right)}`;
}

export class ReloadProgressComponent implements Component {
  private frame = 0;
  private readonly lease: MotionLease;

  constructor(ui: Pick<TUI, "requestRender">, motion: MotionRuntime = new MotionRuntime("full")) {
    this.lease = motion.repeat(RELOAD_MOTION, () => {
      this.frame += 1;
      ui.requestRender();
    });
  }

  render(width: number): string[] {
    const renderWidth = Math.max(1, Math.floor(width));
    const emptyLine = " ".repeat(renderWidth);
    return [emptyLine, renderCenteredLine(renderWidth, this.frame), emptyLine];
  }

  invalidate(): void {}

  dispose(): void {
    this.lease.stop();
  }
}
