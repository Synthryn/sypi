import type { AbortReceipt } from "../abort.ts";
import {
  type DoubleEscapeAction,
  type EscapeContext,
  type EscapeOutcome,
  resolveEscape,
} from "./escape.ts";
import {
  type BindingTable,
  type Intent,
  KEY_ESC,
  type PointerHit,
  type SgrMouseEvent,
} from "./list-surface-event.ts";
import type { FocusStack } from "./list-surface-focus.ts";

export interface PositionedMouse extends SgrMouseEvent {
  readonly row: number;
}

export interface RoutedSurface {
  readonly table: BindingTable;
  hitTest(row: number): PointerHit;
  apply(intent: Intent): boolean;
}

export type RouterOutcome =
  | { readonly kind: "handled"; readonly intent: Intent }
  | { readonly kind: "dropped"; readonly reason: string }
  | { readonly kind: "abort"; readonly receipt: AbortReceipt }
  | { readonly kind: "navigate"; readonly to: "tree" | "fork" }
  | { readonly kind: "exit-bash-mode" }
  | { readonly kind: "text"; readonly data: string }
  | { readonly kind: "ignored" };

export interface RouterHost {
  readonly stack: FocusStack;
  readonly surface: () => RoutedSurface;
  readonly decodeMouse: (data: string) => PositionedMouse | null;
  readonly rowOffset?: () => number;
  readonly liveCount: () => number;
  readonly abort: () => Promise<AbortReceipt>;
  readonly editor: () => Pick<EscapeContext, "bashMode" | "editorEmpty">;
  readonly doubleEscapeAction: () => DoubleEscapeAction;
  readonly now?: () => number;
}

/** Route terminal input through mouse decoding, global gestures, and the active focus layer. */
export class InputRouter {
  private readonly host: RouterHost;
  private readonly clock: () => number;
  private lastEscapeAt = Number.NEGATIVE_INFINITY;

  constructor(host: RouterHost) {
    this.host = host;
    this.clock = host.now ?? Date.now;
  }

  async feed(data: string): Promise<RouterOutcome> {
    const mouse = this.host.decodeMouse(data);
    if (mouse !== null) {
      const surface = this.host.surface();
      const offset = this.host.rowOffset?.() ?? 0;
      const intent = surface.table.pointer(mouse, surface.hitTest(mouse.row - offset));
      return intent === undefined ? { kind: "ignored" } : await this.route(intent);
    }
    if (data === KEY_ESC) {
      const outcome = this.ladder();
      if (outcome.kind !== "none") return await this.escape(outcome);
    }
    return await this.route(this.host.surface().table.key(data));
  }

  private ladder(): EscapeOutcome {
    const now = this.clock();
    const since = now - this.lastEscapeAt;
    this.lastEscapeAt = now;
    return resolveEscape({
      cancellableLive: this.host.liveCount() > 0,
      doubleEscapeAction: this.host.doubleEscapeAction(),
      sinceLastEscapeMs: since,
      ...this.host.editor(),
    });
  }

  private async escape(outcome: EscapeOutcome): Promise<RouterOutcome> {
    switch (outcome.kind) {
      case "abort":
        return { kind: "abort", receipt: await this.host.abort() };
      case "navigate":
        return { kind: "navigate", to: outcome.to };
      case "exit-bash-mode":
        return { kind: "exit-bash-mode" };
      case "arm-double":
        return await this.route(this.host.surface().table.key(KEY_ESC));
      default:
        return { kind: "ignored" };
    }
  }

  private async route(intent: Intent): Promise<RouterOutcome> {
    const decision = this.host.stack.route(intent);
    if (decision.to === "dropped") return { kind: "dropped", reason: decision.reason };
    if (decision.to === "global") return { kind: "abort", receipt: await this.host.abort() };
    if (intent.kind === "text") return { kind: "text", data: intent.data };
    this.host.surface().apply(intent);
    return { kind: "handled", intent };
  }
}
