/**
 * sypi-core/tui/shell — transcript, input routing, overlays and focus, all on
 * the one event model. Every surface the product mounts goes through here;
 * `tui/board.ts` is the mount adapter the inherited host still calls.
 */
export * from "./mount.ts";
export * from "./overlay.ts";
export * from "./router.ts";
export * from "./surface.ts";
export * from "./transcript.ts";
