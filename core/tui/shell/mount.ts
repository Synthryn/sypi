/**
 * sypi-core/tui/shell/mount — the adapter that mounts a {@link ListSurface}
 * inside the host we inherited.
 *
 * This is the seam, named rather than implied. The inherited interactive host
 * still owns the process: it reads stdin, paints the transcript and resolves
 * the global Escape. What it hands a mounted surface is a component with
 * `render`/`handleInput`/`dispose`, plus a way to consume raw terminal bytes.
 * Everything above that line — which surface owns input, what the terminal is
 * asked to report, how a byte becomes an intent — is the shell's, and only the
 * shell's.
 *
 * One consequence worth stating: a board's router deliberately reports nothing
 * cancellable, so Escape resolves to the surface's own dismiss rather than to a
 * session-wide abort. Global abort stays with the process host until it moves.
 */
import type { Component } from "@synthryn/sypi-tui";
import type { AbortReceipt } from "../../../packages/coding-agent/src/core/abort.ts";
import type { Fg } from "../../../packages/coding-agent/src/core/card.ts";
import type { PointerPolicy } from "../../../packages/coding-agent/src/core/tui/list-surface-focus.ts";
import {
  InputRouter,
  type RouterOutcome,
} from "../../../packages/coding-agent/src/core/tui/list-surface-router.ts";
import { parseSgrMouse, type MouseTerminal, type TerminalInputRegistrar } from "../mouse.ts";
import { ShellHost } from "./overlay.ts";
import { ListSurface } from "./surface.ts";

/** A mounted component carrying the optional dispose hook the host honours. */
export type MountedComponent = Component & { dispose?: () => void };

/** A component that declares the surface behind it, so a mount can find it. */
export type SurfaceComponent = MountedComponent & { readonly surface: ListSurface };

/** Identity colouring, for a host that exposes no usable theme. */
const PLAIN_FG: Fg = (_role, text) => text;

/** The receipt a board's router returns: it owns no cancellable work. */
const NOTHING_RUNNING: AbortReceipt = {
  cancelled: { request: 0, tool: 0, subagent: 0, stream: 0, timer: 0 },
  failures: [],
  total: 0,
  clean: true,
};

/** The SGR-1006 report prefix — the only bytes a mount claims outright. */
const MOUSE_PREFIX = "\x1b[<";

/**
 * A surface standing in for one the shell does not own — the inherited host's
 * transcript. Its policy keeps mouse tracking off while nothing is mounted,
 * which is the whole reason a mount needs a base at all.
 */
export function inertSurface(id: string, pointer: PointerPolicy): ListSurface {
  return new ListSurface({
    id,
    pointer,
    fg: PLAIN_FG,
    emptyState: "",
    showLegend: false,
  });
}

/** Wrap a surface as a mountable component, with the marker a mount looks for. */
export function surfaceComponent(surface: ListSurface, onDispose?: () => void): SurfaceComponent {
  let cache: { width: number; hash: string; lines: string[] } | undefined;
  const component: SurfaceComponent = {
    surface,
    render(width: number): string[] {
      const hash = surface.stateHash();
      if (cache === undefined || cache.width !== width || cache.hash !== hash) {
        cache = { width, hash, lines: surface.render(width) };
      }
      return cache.lines;
    },
    invalidate(): void {
      cache = undefined;
    },
  };
  if (onDispose !== undefined) component.dispose = onDispose;
  return component;
}

/** The surface behind a component, or undefined when it is a legacy inner. */
export function surfaceOf(component: Component): ListSurface | undefined {
  const marked = (component as Partial<SurfaceComponent>).surface;
  return marked instanceof ListSurface ? marked : undefined;
}

export interface ShellMountOptions {
  /** Terminal rows of chrome above the surface's first row (a centered frame). */
  readonly rowOffset?: number;
  /** Ask the host to repaint after an intent lands. */
  readonly requestRender?: () => void;
  /** The `tui.terminal` write surface, for the tracking sequences. */
  readonly terminal?: MouseTerminal | undefined;
  /** The host's raw-input registrar, which is how mouse reports actually arrive. */
  readonly onTerminalInput?: TerminalInputRegistrar | undefined;
  /** Surfaced when routing a byte throws, rather than swallowed. */
  readonly onError?: (error: Error) => void;
}

export interface ShellMount {
  readonly host: ShellHost;
  readonly router: InputRouter;
  /** Route one chunk of input; true when the shell consumed it. */
  handle(data: string): boolean;
  /** Unmount, unsubscribe and turn tracking off. Idempotent. */
  dispose(): void;
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * Mount `surface` on its own shell host: tracking armed from the surface's
 * pointer policy, one router over both devices, torn down exactly once.
 * Exception-safe — a failed subscribe rolls tracking back before it propagates.
 */
export function mountSurface(surface: ListSurface, options: ShellMountOptions = {}): ShellMount {
  const host = new ShellHost({
    base: inertSurface("transcript", "none"),
    terminal: options.terminal,
  });
  const rowOffset = Math.max(0, options.rowOffset ?? 0);
  const router = new InputRouter({
    stack: host.stack,
    surface: () => host.owner,
    decodeMouse: parseSgrMouse,
    rowOffset: () => rowOffset,
    // A board owns no cancellable work, so the ladder falls straight through to
    // the surface's dismiss. Global abort is still the process host's.
    liveCount: () => 0,
    abort: () => Promise.resolve(NOTHING_RUNNING),
    editor: () => ({ bashMode: false, editorEmpty: true }),
    doubleEscapeAction: () => "none",
  });

  let unsubscribe: (() => void) | undefined;
  let disposed = false;

  const settle = (outcome: RouterOutcome): void => {
    if (outcome.kind === "handled") options.requestRender?.();
  };
  const pump = (data: string): void => {
    router
      .feed(data)
      .then(settle)
      .catch((error: unknown) => options.onError?.(asError(error)));
  };
  // Only mouse reports are claimed from the raw stream; keys still reach the
  // editor, and arrive here through the component's own `handleInput`.
  const claimMouse = (data: string): boolean => {
    if (disposed || !data.startsWith(MOUSE_PREFIX) || parseSgrMouse(data) === null) return false;
    pump(data);
    return true;
  };

  const unmount = host.mount(surface);
  try {
    const register = options.onTerminalInput;
    if (typeof register === "function") {
      unsubscribe = register((data) => (claimMouse(data) ? { consume: true } : undefined));
    }
  } catch (error) {
    unmount();
    host.dispose();
    throw error;
  }

  return {
    host,
    router,
    handle(data: string): boolean {
      if (disposed) return false;
      pump(data);
      return true;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        unsubscribe?.();
      } finally {
        unmount();
        host.dispose();
      }
    },
  };
}
