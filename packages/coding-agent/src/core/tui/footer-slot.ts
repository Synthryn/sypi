/**
 * sypi-core/tui/footer-slot — the one footer row at the UI root.
 *
 * The row holds a single component, and the built-in statusline claims it
 * through the very same `ctx.ui.setFooter()` an extension uses: the extension
 * runner emits the core statusline's `session_start` ahead of every
 * extension's, so the first claim of a session is always the statusline's.
 *
 * That is why the slot keeps the first factory to claim an empty row as its
 * fallback. An extension that clears its own footer gets the statusline back
 * rather than leaving the user with a blank row until the next session.
 */

/** The UI root a footer is mounted into. */
export interface FooterSlotHost<C> {
  addChild(component: C): void;
  removeChild(component: C): void;
  requestRender(): void;
}

export class FooterSlot<C extends { dispose?(): void }> {
  private readonly host: FooterSlotHost<C>;
  private fallback: (() => C) | undefined;
  private mounted: C | undefined;

  constructor(host: FooterSlotHost<C>) {
    this.host = host;
  }

  /** The mounted footer, or undefined while the row is empty. */
  get current(): C | undefined {
    return this.mounted;
  }

  /** Whether clearing the row would restore a footer. */
  get hasFallback(): boolean {
    return this.fallback !== undefined;
  }

  /**
   * Mount `create`'s footer. Passing undefined restores the session's first
   * footer — the statusline — and empties the row only when there has not been
   * one yet.
   */
  set(create: (() => C) | undefined): void {
    this.fallback ??= create;
    this.mount(create ?? this.fallback);
  }

  /**
   * Empty the row and forget the fallback, so the next claim starts a fresh
   * chain. Used at the boundaries where the extension set is torn down and the
   * statusline re-registers: session invalidate and `/reload`.
   */
  reset(): void {
    this.fallback = undefined;
    this.mount(undefined);
  }

  private mount(create: (() => C) | undefined): void {
    if (this.mounted !== undefined) {
      this.mounted.dispose?.();
      this.host.removeChild(this.mounted);
    }
    this.mounted = create?.();
    if (this.mounted !== undefined) this.host.addChild(this.mounted);
    this.host.requestRender();
  }
}
