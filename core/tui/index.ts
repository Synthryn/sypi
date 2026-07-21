/**
 * jardopi-core/tui — the primitives tier beneath every kit surface (T-335).
 *
 * Width-safe component boundary, stack/box layout, reset-safe styled spans,
 * and the (width, state-hash) render memo. Card/Board/Picker and every future
 * component build on these; extensions reach them through core's barrel.
 * `sliceByColumn` is re-exported alongside width.ts' visibleWidth /
 * truncateToWidth so component code never hand-measures columns.
 */
export * from "./component.ts";
export * from "./keyvalue.ts";
export * from "./layout.ts";
export * from "./progress.ts";
export * from "./segment.ts";
export * from "./span.ts";
export * from "./table.ts";
export { sliceByColumn } from "@earendil-works/pi-tui";
