import { createContext } from "react";
import type { ControlSize } from "@synthryn/sytui";

/**
 * The height a container (header, composer, card) gives the controls in it that name no size of
 * their own. `double` is two rows on pixels, `row` one row on a touch window too, for a container
 * whose content needs the rest; undefined follows `ui.buttonSize` and the window.
 */
export const ControlHeight = createContext<"regular" | "compact" | "double" | "row" | undefined>(
  undefined,
);

/** A `double` control's height as a class: SyTUI has no two-row size on pixels. */
export const DOUBLE_HEIGHT = "min-h-[2rem]";

/**
 * Classes for a kit button of `size` whose content sets its height (a row with a subtitle), where
 * SyTUI fixes a height for each size.
 */
export const hugging = (size: ControlSize): string =>
  size === "small" ? "h-auto" : "mt-0 h-auto py-[16px]";
