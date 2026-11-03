import { UIActionRegistry, type UIActionHandler } from "@sytui/jsx";

/**
 * An action registry that resolves handlers from a caller-owned object on every dispatch.
 * The workspace adds and removes command handlers as its views change, and the host resolves a
 * handler when input arrives, so a snapshot of the object taken at start-up would go stale.
 */
export class LiveActionRegistry extends UIActionRegistry {
  readonly #live: Readonly<Record<string, UIActionHandler | undefined>>;

  constructor(live: Readonly<Record<string, UIActionHandler | undefined>>) {
    super();
    this.#live = live;
  }

  override getHandler(commandId: string): UIActionHandler | undefined {
    return this.#live[commandId] ?? super.getHandler(commandId);
  }
}
