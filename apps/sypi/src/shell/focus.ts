import type { Feature } from "../features/feature.ts";
import { showToast } from "../features/toasts/hub.ts";
import { fill } from "../text/template.ts";
import { answeredInZen } from "./full-only.ts";

export const FOCUS_TOGGLE = "focus.toggle";

/**
 * Focus mode: the shell drops the header, sidebars and (by setting) the status line and centres the
 * conversation and composer at the `focus.width` reading width. The toggle key, the palette and
 * `/focus` all run `focus.toggle`; the state is `app.focus`, which the Full shell reads (Zen says so).
 */
export const focusFeature: Feature = {
  id: "focus",
  install({ app, config, actions }) {
    if (config.get().focus.startOn) app.set((state) => ({ ...state, focus: true }));
    const undo = actions.provide({
      id: FOCUS_TOGGLE,
      run() {
        if (answeredInZen(app, config, "Focus mode")) return;
        const on = app.get().focus !== true;
        app.set((state) => ({ ...state, focus: on }));
        const words = config.get().focus;
        const text = on
          ? fill(words.enterToast, { key: config.get().keys.focus })
          : words.leaveToast;
        showToast(app, { tone: "info", text });
      },
    });
    return undo;
  },
};
