import { setImmediate } from "node:timers/promises";
import type { mountFeature } from "../features/testing.tsx";
import { vi } from "vitest";

type Mounted = Pick<Awaited<ReturnType<typeof mountFeature>>, "view" | "focused">;

/** The press guard a person waits out between two presses; motion off, so a frame is what is there. */
export const GUARDED = { progress: { reduceMotion: true }, ask: { permissionGuardMillis: 1000 } };

export const SMALL = [
  [40, 12],
  [80, 24],
] as const;

export const words = (count: number): string[] =>
  Array.from({ length: count }, (_, at) => `word${String(at + 1).padStart(3, "0")}`);

/** Lets what waits be drawn: a few turns of the event loop, which the faked timers leave alone. */
export async function drawn(): Promise<void> {
  for (let turn = 0; turn < 4; turn++) await setImmediate();
}

/** Lets the guard's time pass and what waits be drawn. */
export async function pause(): Promise<void> {
  await drawn();
  await vi.advanceTimersByTimeAsync(1100);
  await drawn();
}

/** Walks the focus to the button `name` with Tab, as a person without a pointer does. */
export async function tabTo({ view, focused }: Mounted, name: RegExp): Promise<void> {
  for (let tabs = 0; tabs < 60; tabs++) {
    const at = focused();
    const button = view.queryByRole("button", { name });
    if (
      at !== null &&
      button !== null &&
      button.column !== null &&
      button.row !== null &&
      button.column >= at.column &&
      button.column < at.column + at.width &&
      button.row >= at.row &&
      button.row < at.row + at.height
    )
      return;
    await view.user.keyboard("{Tab}");
  }
  throw new Error(`no focus on ${name}:\n${view.frame()}`);
}

/** Presses `key` on what has the focus until `granted`; the words that were never on screen by then. */
export async function unseenWhenGranted(
  { view }: Pick<Mounted, "view">,
  all: readonly string[],
  granted: () => boolean,
  key: "{Enter}" | " " = "{Enter}",
): Promise<string[]> {
  const seen = new Set<string>();
  for (let press = 0; press < 90; press++) {
    await pause();
    if (granted()) return all.filter((word) => !seen.has(word));
    const frame = view.frame();
    for (const word of all) if (frame.includes(word)) seen.add(word);
    await view.user.keyboard(key);
  }
  throw new Error(`never granted:\n${view.frame()}`);
}
