/**
 * jardopi-core/tui — the primitives tier beneath every kit surface.
 *
 * Width-safe component boundary, stack/box layout, reset-safe styled spans,
 * and the (width, state-hash) render memo. Card/Board/Picker and every future
 * component build on these; extensions reach them through core's barrel.
 * `sliceByColumn` is re-exported alongside width.ts' visibleWidth /
 * truncateToWidth so component code never hand-measures columns.
 *
 * Transpile diet (T-357, same trick as T-351): under jiti this barrel used to
 * transpile+eval all ~15 tui modules on the first core import (~520 ms solo).
 * Only the light always-used cluster stays a value export — board (which
 * value-imports mouse), card, frame, layout, span, component, plus the small
 * keyvalue/meter/toast/wrap leaves. The heavy rare components (collapsible,
 * diff, form, progress, scroll, segment, table, tabs) are re-exported
 * `export type *` — erased at runtime — and their VALUES are deep-imported by
 * the one or two extensions that use each (allowlisted in check-boundaries).
 * tsc enforces the split: a value import of a type-only re-export is a
 * compile error under verbatimModuleSyntax.
 */
export * from "./board.ts";
export * from "./card.ts";
export * from "./component.ts";
export * from "./frame.ts";
export * from "./keyvalue.ts";
export * from "./layout.ts";
export * from "./meter.ts";
export * from "./mouse.ts";
export * from "./span.ts";
export * from "./toast.ts";
export * from "./wrap.ts";
export { sliceByColumn } from "@earendil-works/pi-tui";

// Heavy components — types only (free); values via allowlisted deep import.
export type * from "./collapsible.ts";
export type * from "./diff.ts";
export type * from "./form.ts";
export type * from "./progress.ts";
export type * from "./scroll.ts";
export type * from "./segment.ts";
export type * from "./table.ts";
export type * from "./tabs.ts";
