import { UIActionRegistry, type UIActionHandler } from "@sytui/jsx";

/**
 * An action registry that falls back to commands the workspace keeps in a caller-owned object.
 * Views own their commands through `useAction`, for exactly as long as they are mounted, and an
 * owned handler always wins. What remains in the object are the keymap and host commands that no
 * mounted view carries; they change as the workspace's state changes, so the host resolves them
 * on every dispatch instead of from a snapshot taken at start-up.
 */
export class LiveActionRegistry extends UIActionRegistry {
  readonly #live: Readonly<Record<string, UIActionHandler | undefined>>;

  constructor(live: Readonly<Record<string, UIActionHandler | undefined>>) {
    super();
    this.#live = live;
  }

  override getHandler(commandId: string): UIActionHandler | undefined {
    return super.getHandler(commandId) ?? this.#live[commandId];
  }
}
