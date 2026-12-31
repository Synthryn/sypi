import { createContext, type ComponentProps } from "react";
import * as sytui from "@synthryn/sytui";

export type ControlSize = NonNullable<ComponentProps<typeof sytui.Button>["size"]>;

// SyTUI renamed `sm` and `md` to `small` and `default`; only the newer build has this export.
export const newerSyTUI = "ControlSizeContext" in sytui;

/**
 * The height a container (header, composer, card) gives the controls in it that name no size of
 * their own. `double` is two rows on pixels, `row` one row on a touch window too, for a container
 * whose content needs the rest; undefined follows `ui.buttonSize` and the window.
 */
export const ControlHeight = createContext<"regular" | "compact" | "double" | "row" | undefined>(
  undefined,
);

/** A `double` control's height as a class: both SyTUI versions honour a minimum, not one size name. */
export const DOUBLE_HEIGHT = "min-h-[2rem]";

/** SyTUI's one-row control. */
export const SMALL_CONTROL = (newerSyTUI ? "small" : "sm") as ControlSize;
/** SyTUI's ordinary button height. */
export const REGULAR_CONTROL = (newerSyTUI ? "default" : "md") as ControlSize;

/**
 * A button's default classes for content that sets its own height (a row with a subtitle). The
 * renamed build fixes each size's height; the published one pads instead, and has nothing to strip.
 */
export function contentSized(classes = ""): string {
  return classes
    .replace(/(?<=^|\s)(?:h-4|mt-4)(?=\s|$)/gu, "")
    .replace(/(?<=^|\s)(?:h-8|h-12)(?=\s|$)/gu, "py-[16px]");
}

/**
 * A button's default classes without the kit's focus colours, for a button that paints its own focus.
 * The kit's fill wins over ours, and an icon or key cap with a colour of its own is unreadable on it.
 * Its colours for the children (`**:`) go too: they win over the ink our fill needs.
 */
export const withoutFocusColors = (classes = ""): string =>
  classes
    .split(/\s+/u)
    .filter((name) => !/\[focus-visible\]:(?:\S+:)?(?:bg|text)-/u.test(name))
    .join(" ");

/** The focus states of the kit's button, without its sizes and fills. */
export const focusClasses = (classes: string): string =>
  classes
    .split(" ")
    .filter((name) => name.startsWith("data-[focus"))
    .join(" ");
