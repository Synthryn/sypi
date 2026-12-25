import DefaultTheme from "vitepress/theme";
// oxlint-disable-next-line import/no-unassigned-import -- a stylesheet is imported for its effect
import "./brand.css";
import { showCrystal } from "./crystal";

export default {
  extends: DefaultTheme,
  enhanceApp() {
    // The build also runs this on the server, where there is no page to draw on.
    if (typeof document !== "undefined") showCrystal({ seed: 7, coral: 3 });
  },
};
