/**
 * sypi-core/tui/shell/router — the one input pipeline the shell runs.
 *
 * Order is the contract, not a preference: mouse bytes decode before anything
 * can mistake them for keystrokes, the global gestures resolve before focus is
 * consulted so abort reaches the tree from any surface, and only what is left
 * is handed to the layer that owns input. Every byte the terminal delivers
 * takes this path exactly once.
 *
 * The router never branches on the device. It produces an {@link Intent} and
 * asks the focus stack where that intent goes; a surface receives the same
 * intent whether an arrow key or a wheel notch produced it.
 */
import type { AbortReceipt } from "../../../packages/coding-agent/src/core/abort.ts";
import {
  type DoubleEscapeAction,
  type EscapeContext,
  type EscapeOutcome,
  resolveEscape,
} from "../../../packages/coding-agent/src/core/tui/escape.ts";
import {
  type Intent,
  KEY_ESC,
} from "../../../packages/coding-agent/src/core/tui/list-surface-event.ts";
import type { FocusStack } from "../../../packages/coding-agent/src/core/tui/list-surface-focus.ts";
import { parseSgrMouse } from "../mouse.ts";
import type { ListSurface } from "./surface.ts";

/** What the router did with one chunk of input. */
export type RouterOutcome =
  | { readonly kind: "handled"; readonly intent: Intent }
  | { readonly kind: "dropped"; readonly reason: string }
  | { readonly kind: "abort"; readonly receipt: AbortReceipt }
  | { readonly kind: "navigate"; readonly to: "tree" | "fork" }
  | { readonly kind: "exit-bash-mode" }
  | { readonly kind: "text"; readonly data: string }
  | { readonly kind: "ignored" };

/** The state and effects the router borrows from the shell around it. */
export interface RouterHost {
  readonly stack: FocusStack;
  /** The surface owning input right now — its table decodes, its hit-test places. */
  readonly surface: () => ListSurface;
  /** Terminal rows above the owning surface's first row, subtracted from a mouse row. */
  readonly rowOffset?: () => number;
  /** Scopes the abort tree can still stop. */
  readonly liveCount: () => number;
  /** Stop everything reachable. Called only when the ladder says abort. */
  readonly abort: () => Promise<AbortReceipt>;
  /** The editor state the Escape ladder reads. */
  readonly editor: () => Pick<EscapeContext, "bashMode" | "editorEmpty">;
  readonly doubleEscapeAction: () => DoubleEscapeAction;
  /** Monotonic clock; injected so the double-Escape window is deterministic under test. */
  readonly now?: () => number;
}

/**
 * One decoded chunk of input, routed. Construct once per shell; feed it every
 * byte the terminal produces.
 */
export class InputRouter {
  private readonly host: RouterHost;
  private readonly clock: () => number;
  private lastEscapeAt = Number.NEGATIVE_INFINITY;

  constructor(host: RouterHost) {
    this.host = host;
    this.clock = host.now ?? Date.now;
  }

  async feed(data: string): Promise<RouterOutcome> {
    const mouse = parseSgrMouse(data);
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

  /** Resolve the Escape ladder against the shell's current state. */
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
        // The gesture is armed but Escape still means "close" to whatever owns
        // focus, so the press is not swallowed on the way to the surface.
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
