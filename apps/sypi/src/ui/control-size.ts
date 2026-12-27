import type { ComponentProps } from "react";
import * as sytui from "@synthryn/sytui";

export type ControlSize = NonNullable<ComponentProps<typeof sytui.Button>["size"]>;

// SyTUI renamed `sm` and `md` to `small` and `default`; only the renamed build has this export.
const renamed = "ControlSizeContext" in sytui;

/** SyTUI's one-row control. */
export const SMALL_CONTROL = (renamed ? "small" : "sm") as ControlSize;
/** SyTUI's ordinary button height. */
export const REGULAR_CONTROL = (renamed ? "default" : "md") as ControlSize;

/**
 * A button's default classes for content that sets its own height (a row with a subtitle). The
 * renamed build fixes each size's height; the published one pads instead, and has nothing to strip.
 */
export function contentSized(classes = ""): string {
  return classes
    .replace(/(?<=^|\s)(?:h-4|mt-4)(?=\s|$)/gu, "")
    .replace(/(?<=^|\s)(?:h-8|h-12)(?=\s|$)/gu, "py-[16px]");
}

const KIT_FOCUS_COLOR = /\[focus-visible\]:(?:bg|text)-/u;

/** Whether the kit marks keyboard focus with a fill, as the renamed build does on one row of cells. */
export const fillsOnFocus = (classes = ""): boolean => KIT_FOCUS_COLOR.test(classes);

/**
 * A button's default classes without the kit's focus colours, for a button that paints its own focus.
 * The kit's fill wins over ours, and an icon or key cap with a colour of its own is unreadable on it.
 */
export const withoutFocusColors = (classes = ""): string =>
  classes
    .split(/\s+/u)
    .filter((name) => !fillsOnFocus(name))
    .join(" ");

/** The focus states of the kit's button, without its sizes and fills. */
export const focusClasses = (classes: string): string =>
  classes
    .split(" ")
    .filter((name) => name.startsWith("data-[focus"))
    .join(" ");
