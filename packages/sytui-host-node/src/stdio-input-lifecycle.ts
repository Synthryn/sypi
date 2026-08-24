import type { StdioInputOwnership, StdioInputStream } from "./stdio.ts";

/** Owns only the stdin flow transition required by one terminal handle. */
export class StdioInputLifecycle {
  readonly #input: StdioInputStream;
  readonly #ownership: StdioInputOwnership;
  readonly #wasPaused: boolean | null;
  #started = false;
  #released = false;

  constructor(input: StdioInputStream, ownership: unknown) {
    this.#input = input;
    this.#ownership = ownership === "borrowed" ? "borrowed" : "owned";
    this.#wasPaused = this.#ownership === "borrowed" ? readInputPaused(input) : null;
  }

  get ownership(): StdioInputOwnership {
    return this.#ownership;
  }

  start(): void {
    if (this.#ownership === "borrowed" && this.#wasPaused !== true) return;
    this.#started = true;
    this.#input.resume();
  }

  release(): void {
    if (this.#released) return;
    if (!this.#started && (this.#ownership !== "owned" || this.#wasPaused !== true)) {
      this.#released = true;
      return;
    }
    this.#input.pause();
    this.#released = true;
  }
}

function readInputPaused(input: StdioInputStream): boolean | null {
  try {
    return typeof input.isPaused === "function" ? input.isPaused() : null;
  } catch (cause: unknown) {
    // An embedding stream may expose a throwing accessor; keep borrowed flow
    // untouched when its initial state cannot be observed.
    if (cause instanceof Error) return null;
    return null;
  }
}
