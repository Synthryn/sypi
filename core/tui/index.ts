/**
 * jardopi-core/tui — the primitives tier beneath every kit surface (T-335).
 *
 * Width-safe component boundary, stack/box layout, reset-safe styled spans,
 * and the (width, state-hash) render memo. Card/Board/Picker and every future
 * component build on these; extensions reach them through core's barrel.
 * `sliceByColumn` is re-exported alongside width.ts' visibleWidth /
 * truncateToWidth so component code never hand-measures columns.
 */
export * from "./board.ts";
export * from "./card.ts";
export * from "./collapsible.ts";
export * from "./component.ts";
export * from "./diff.ts";
export * from "./form.ts";
export * from "./frame.ts";
export * from "./keyvalue.ts";
export * from "./layout.ts";
export * from "./meter.ts";
export * from "./mouse.ts";
export * from "./progress.ts";
export * from "./scroll.ts";
export * from "./segment.ts";
export * from "./span.ts";
export * from "./table.ts";
export * from "./tabs.ts";
export * from "./toast.ts";
export * from "./wrap.ts";
export { sliceByColumn } from "@earendil-works/pi-tui";
