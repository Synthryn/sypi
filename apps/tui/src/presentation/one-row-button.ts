/**
 * Variant buttons that sit in one terminal row: a zero-padded, one-cell height keeps them from
 * growing a border row. Rounded corners are kept; SyTUI draws the label once on every route.
 */
export const ONE_ROW_BUTTON = {
  style: { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } },
} as const;

/** The same one-row button sized to its label, for control groups that must not spread across a row. */
export const COMPACT_ROW_BUTTON = {
  style: {
    layout: { ...ONE_ROW_BUTTON.style.layout, width: { kind: "auto" as const } },
  },
} as const;

/** A one-row button with one cell of side padding, for borderless segments in a shared track. */
export const SEGMENT_ROW_BUTTON = {
  style: {
    layout: {
      height: ONE_ROW_BUTTON.style.layout.height,
      width: { kind: "auto" as const },
      padding: 0,
      paddingLeft: 1,
      paddingRight: 1,
    },
  },
} as const;
