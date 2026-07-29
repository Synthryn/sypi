/**
 * sypi-core/tui — the primitives tier beneath every kit surface. Heavy
 * rare components are `export type *` only, erased at runtime, so jiti's
 * eager barrel transpile stays light; values need a deep import.
 */
export * from "./activity.ts";
export * from "./board.ts";
export * from "./card.ts";
export * from "./component.ts";
export * from "./density.ts";
export * from "./escape.ts";
export * from "./event.ts";
export * from "./focus.ts";
export * from "./frame.ts";
export * from "./intro.ts";
export * from "./legend.ts";
export * from "./keyvalue.ts";
export * from "./layout.ts";
export * from "./meter.ts";
export * from "./motion.ts";
export * from "./mouse.ts";
export * from "./shell/index.ts";
export * from "./span.ts";
export * from "./toast.ts";
export * from "./wrap.ts";
export { sliceByColumn } from "@synthryn/sypi-tui";

// Heavy components — types only (free); values via allowlisted deep import.
export type * from "./collapsible.ts";
export type * from "./diff.ts";
export type * from "./form.ts";
export type * from "./progress.ts";
export type * from "./scroll.ts";
export type * from "./segment.ts";
export type * from "./table.ts";
export type * from "./tabs.ts";
