/**
 * Reusable countdown timer for dialog components.
 */

import type { TUI } from "@synthryn/sypi-tui";
import type { MotionSpec } from "../../../core/tui/motion.ts";
import { MotionRuntime, type MotionLease } from "../motion-runtime.ts";

type CountdownTui = Pick<TUI, "requestRender">;

export class CountdownTimer {
  private visualLease: MotionLease | undefined;
  private expiryLease: MotionLease | undefined;
  private remainingSeconds: number;
  private disposed = false;
  private readonly deadline: number;
  private readonly tui: CountdownTui | undefined;
  private readonly onTick: (seconds: number) => void;
  private readonly onExpire: () => void;
  private readonly motion: MotionRuntime;

  constructor(
    timeoutMs: number,
    tui: CountdownTui | undefined,
    onTick: (seconds: number) => void,
    onExpire: () => void,
    motion: MotionRuntime = new MotionRuntime("full"),
    motionSpec?: MotionSpec,
  ) {
    this.tui = tui;
    this.onTick = onTick;
    this.onExpire = onExpire;
    this.motion = motion;
    this.remainingSeconds = Math.ceil(timeoutMs / 1000);
    this.deadline = this.motion.now() + timeoutMs;
    this.onTick(this.remainingSeconds);
    if (motionSpec) {
      this.visualLease = this.motion.repeat(motionSpec, () => this.repaint());
    }
    this.expiryLease = this.motion.after(timeoutMs, () => {
      if (this.disposed) return;
      this.dispose();
      this.onExpire();
    });
  }

  private repaint(): void {
    if (this.disposed) return;
    const remaining = Math.max(0, Math.ceil((this.deadline - this.motion.now()) / 1000));
    if (remaining === this.remainingSeconds) return;
    this.remainingSeconds = remaining;
    this.onTick(remaining);
    this.tui?.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.visualLease?.stop();
    this.visualLease = undefined;
    this.expiryLease?.stop();
    this.expiryLease = undefined;
  }
}
