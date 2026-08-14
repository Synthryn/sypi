/**
 * One-field report composer.
 *
 * The user types what happened; everything else a maintainer needs is
 * attached automatically (app version, platform, model, repository). The
 * attached line names exactly what ships and the safety line states what
 * never does, so submitting is the confirmation that the report is safe to
 * send. Rendering stays local and side-effect free; persistence and the
 * clipboard transaction remain owned by the command loop.
 */
import {
  type Component,
  type PointerIntent,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";

import {
  SAFE_CONTEXT_KEYS,
  screenTextSecrets,
  type SafeContextSource,
} from "../../../core/report-model.ts";

export interface ReportWorkspaceTheme {
  readonly accent: (text: string) => string;
  readonly muted: (text: string) => string;
  readonly selected: (text: string) => string;
  readonly warning: (text: string) => string;
}

export interface ReportWorkspaceOptions {
  /** Product context that will be attached on submit; shown verbatim. */
  readonly context: SafeContextSource;
  readonly theme: ReportWorkspaceTheme;
  readonly onDone: (text: string | undefined) => void;
}

function printable(data: string): boolean {
  return Array.from(data).length === 1 && data >= " " && data !== "\u007f";
}

function narrow(text: string, width: number): string {
  return truncateToWidth(text, Math.max(1, width), "");
}

/** Report composer; caller owns persistence and clipboard effects. */
export class ReportWorkspaceComponent implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  private readonly options: ReportWorkspaceOptions;
  private text = "";
  private message: string | undefined;

  constructor(options: ReportWorkspaceOptions) {
    this.options = options;
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const available = Math.max(1, Math.floor(width));
    context?.publish({
      id: "report-field:details",
      column: 0,
      row: 1,
      width: available,
      height: 1,
      clickOnly: true,
      handlePointer: (intent) => this.handleFieldPointer(intent),
    });
    context?.publish({
      id: "report-submit",
      column: 0,
      row: 4,
      width: available,
      height: 1,
      clickOnly: true,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.submit();
        else if (intent.kind === "dismiss") this.options.onDone(undefined);
      },
    });
    return [
      narrow(this.options.theme.accent("report / what happened"), available),
      narrow(
        this.options.theme.selected(`> ${this.text === "" ? "describe what happened" : this.text}`),
        available,
      ),
      narrow(this.options.theme.muted(this.attachedLine()), available),
      narrow(
        this.options.theme.muted(
          "nothing else leaves this machine — no code, files, prompts, or credentials",
        ),
        available,
      ),
      narrow(this.options.theme.muted(this.message ?? "enter/click submit · esc close"), available),
    ];
  }

  handleInput(data: string): void {
    if (data === "\u001b") {
      this.options.onDone(undefined);
      return;
    }
    if (data === "\r" || data === "\n") {
      this.submit();
      return;
    }
    if (data === "\u007f" || data === "\b") {
      this.text = Array.from(this.text).slice(0, -1).join("");
      return;
    }
    if (!printable(data)) return;
    this.text = `${this.text}${data}`;
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private attachedLine(): string {
    const values = SAFE_CONTEXT_KEYS.map((key) => this.options.context[key]).filter(
      (value): value is string => value !== undefined,
    );
    return `attached: ${values.length === 0 ? "none" : values.join(" · ")}`;
  }

  private handleFieldPointer(intent: PointerIntent): void {
    if (intent.kind === "dismiss") this.options.onDone(undefined);
  }

  private submit(): void {
    if (this.text.trim() === "") {
      this.message = "write what happened";
      return;
    }
    if (screenTextSecrets(this.text) !== undefined) {
      this.message = "remove likely credential";
      return;
    }
    this.options.onDone(this.text);
  }
}
