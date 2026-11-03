/**
 * Variant buttons that sit in one terminal row. Rounded corners on a one-row box draw a second,
 * enlarged copy of the label on graphics routes, so these are square color blocks; a
 * zero-padded, one-cell height keeps them from growing a border row.
 */
export const ONE_ROW_BUTTON = {
  className: "rounded-none",
  style: { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } },
} as const;
