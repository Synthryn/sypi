import type { Screen, TestHandle } from "sytui/testing";

interface Scrollable {
  frame(): string;
  getByText: Screen["getByText"];
  user: { scroll(target: TestHandle, rows: number): Promise<void> };
}

/**
 * Every frame of the open sheet scrolled from its top to its bottom, joined, for text below the
 * fold. `anchor` is text in the sheet's scrolling body that is on screen at the start.
 */
export async function framesWhileScrolling(
  view: Scrollable,
  settle: () => Promise<void>,
  anchor: RegExp,
  steps = 6,
): Promise<string> {
  const frames = [view.frame()];
  const target = view.getByText(anchor);
  for (let step = 0; step < steps; step += 1) {
    await view.user.scroll(target, 6);
    await settle();
    frames.push(view.frame());
  }
  return frames.join("\n");
}
