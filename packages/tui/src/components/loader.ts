import type { TUI } from "../tui.ts";
import { Text } from "./text.ts";

export interface LoaderIndicatorOptions {
  /** Animation frames. Use an empty array to hide the indicator. */
  frames?: string[];
  /** Frame interval in milliseconds for animated indicators. */
  intervalMs?: number;
}

type LoaderTimer = ReturnType<typeof setInterval>;

export interface LoaderScheduler {
  setInterval(callback: () => void, periodMs: number): LoaderTimer;
  clearInterval(timer: LoaderTimer): void;
}

/** Optional caller-owned repaint policy. Omitting it preserves legacy loader behavior. */
export interface LoaderMotion {
  readonly periodMs: number;
  readonly scheduler: LoaderScheduler;
}

export type LoaderMessageRenderer = (message: string, frame: number) => string;

const DEFAULT_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const DEFAULT_INTERVAL_MS = 80;

/**
 * Loader component that updates with an optional spinning animation.
 */
export class Loader extends Text {
  private static defaultMotion: LoaderMotion | undefined;
  private frames = [...DEFAULT_FRAMES];
  private intervalMs = DEFAULT_INTERVAL_MS;
  private currentFrame = 0;
  private intervalId: LoaderTimer | null = null;
  private ui: TUI | null = null;
  private renderIndicatorVerbatim = false;
  private animationFrame = 0;
  private spinnerColorFn: (str: string) => string;
  private messageColorFn: (str: string) => string;
  private messageRenderer: LoaderMessageRenderer | undefined;
  private message: string = "loading...";
  private readonly motion: LoaderMotion | undefined;

  constructor(
    ui: TUI,
    spinnerColorFn: (str: string) => string,
    messageColorFn: (str: string) => string,
    message: string = "loading...",
    indicator?: LoaderIndicatorOptions,
    motion?: LoaderMotion,
  ) {
    super("", 1, 0);
    this.ui = ui;
    this.spinnerColorFn = spinnerColorFn;
    this.messageColorFn = messageColorFn;
    this.message = message;
    this.motion = motion ?? Loader.defaultMotion;
    this.setIndicator(indicator);
  }

  /** Set package-host repaint policy before constructing loaders for one UI session. */
  static setDefaultMotion(motion: LoaderMotion | undefined): void {
    Loader.defaultMotion = motion;
  }

  render(width: number): string[] {
    return ["", ...super.render(width)];
  }

  start(): void {
    this.updateDisplay();
    this.restartAnimation();
  }

  stop(): void {
    if (this.intervalId) {
      (this.motion?.scheduler ?? globalThis).clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  dispose(): void {
    this.stop();
  }

  setMessage(message: string): void {
    this.message = message;
    this.updateDisplay();
  }

  setMessageRenderer(renderer?: LoaderMessageRenderer): void {
    this.messageRenderer = renderer;
    this.updateDisplay();
    this.restartAnimation();
  }

  setIndicator(indicator?: LoaderIndicatorOptions): void {
    this.renderIndicatorVerbatim = indicator !== undefined;
    this.frames = indicator?.frames !== undefined ? [...indicator.frames] : [...DEFAULT_FRAMES];
    this.intervalMs =
      indicator?.intervalMs && indicator.intervalMs > 0
        ? indicator.intervalMs
        : DEFAULT_INTERVAL_MS;
    this.currentFrame = 0;
    this.animationFrame = 0;
    this.start();
  }

  private restartAnimation(): void {
    this.stop();
    const periodMs = this.animationPeriodMs();
    if ((this.frames.length <= 1 && this.messageRenderer === undefined) || periodMs <= 0) {
      return;
    }
    const scheduler = this.motion?.scheduler ?? globalThis;
    this.intervalId = scheduler.setInterval(() => {
      this.animationFrame += 1;
      this.currentFrame = (this.currentFrame + 1) % this.frames.length;
      this.updateDisplay();
    }, periodMs);
  }

  private updateDisplay(): void {
    const frame = this.frames[this.currentFrame] ?? "";
    const renderedFrame = this.renderIndicatorVerbatim ? frame : this.spinnerColorFn(frame);
    const indicator = frame.length > 0 ? `${renderedFrame} ` : "";
    const renderedMessage =
      this.animationPeriodMs() > 0
        ? this.messageRenderer?.(this.message, this.animationFrame)
        : undefined;
    this.setText(`${indicator}${renderedMessage ?? this.messageColorFn(this.message)}`);
    if (this.ui) {
      this.ui.requestRender();
    }
  }

  private animationPeriodMs(): number {
    return this.motion?.periodMs ?? this.intervalMs;
  }
}
