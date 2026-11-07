import { testRender as kitTestRender } from "@sytui/testing";
import { sypiTheme } from "../../apps/tui/src/presentation/theme.ts";

/** The kit's `testRender` mounted with the application's own theme; its recipes and token classes resolve nowhere else. */
export const testRender: typeof kitTestRender = (input, options) =>
  kitTestRender(input, { theme: sypiTheme(), ...options });
