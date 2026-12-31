import { createContext } from "react";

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
