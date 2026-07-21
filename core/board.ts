/**
 * jardopi-core/board — compatibility re-export.
 *
 * The board chrome and its open/close event registry moved into the tui tier
 * (`tui/board.ts`, T-337). This file stays as a re-export so existing importers
 * of `../../core/board.ts` keep resolving; new code reaches the same symbols
 * through the core barrel.
 */
export * from "./tui/board.ts";
