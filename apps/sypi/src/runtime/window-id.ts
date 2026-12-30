import { randomUUID } from "node:crypto";

// Loaded by the entry point before the client, so it stays free of the client's imports.
let held: string | undefined;

/** Takes the ID that `/restart` handed on out of the environment, so no program SyPi starts inherits it. */
export function takeWindowId(env: NodeJS.ProcessEnv = process.env): void {
  const value = env["SYPI_WINDOW_ID"];
  delete env["SYPI_WINDOW_ID"];
  if (value !== undefined && /^[0-9a-f-]{36}$/u.test(value)) held = value;
}

/** This window to the runtime, the same across its reconnects and `/restart`: the queue rows it sends carry it. */
export const windowId = (): string => (held ??= randomUUID());

/** For SyPi itself, started again in this window: the work sent before stays the window's own. */
export const windowIdEnv = (): NodeJS.ProcessEnv => ({ SYPI_WINDOW_ID: windowId() });
