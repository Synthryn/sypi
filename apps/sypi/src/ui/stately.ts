import { createRequire } from "node:module";

/**
 * SyTUI loads `react-stately` (hundreds of modules, synchronously) the first time a menu trigger
 * renders, which for SyPi is the first approval: the main thread stalls for 150 ms on an idle
 * machine and over a second under load, and a key pressed meanwhile waits for it. Loading it
 * before the first frame moves that cost to startup; SyTUI's own require then finds it cached.
 */
export function loadStately(): void {
  createRequire(import.meta.resolve("@synthryn/sytui"))("react-stately");
}
