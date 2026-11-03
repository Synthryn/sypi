/**
 * Variant buttons that sit in one terminal row: a zero-padded, one-cell height keeps them from
 * growing a border row. Rounded corners are kept; SyTUI draws the label once on every route.
 */
export const ONE_ROW_BUTTON = {
  style: { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } },
} as const;
