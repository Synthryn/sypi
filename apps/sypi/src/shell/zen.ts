import type { Feature } from "../features/feature.ts";
import { showToast } from "../features/toasts/hub.ts";
import { fill } from "../text/template.ts";
import { answeredInMinimal } from "./full-only.ts";

export const ZEN_TOGGLE = "zen.toggle";

/**
 * Zen mode: the shell drops the header, sidebars and (by setting) the status line and centres the
 * conversation and composer at the `zen.width` reading width. The toggle key, the palette and
 * `/zen` all run `zen.toggle`; the state is `app.zen`, which the Full shell reads (Minimal says so).
 */
export const zenFeature: Feature = {
  id: "zen",
  install({ app, config, actions }) {
    if (config.get().zen.startOn) app.set((state) => ({ ...state, zen: true }));
    const undo = actions.provide({
      id: ZEN_TOGGLE,
      title: "Zen mode",
      run() {
        if (answeredInMinimal(app, config, "Zen mode")) return;
        const on = app.get().zen !== true;
        app.set((state) => ({ ...state, zen: on }));
        const words = config.get().zen;
        const text = on ? fill(words.enterToast, { key: config.get().keys.zen }) : words.leaveToast;
        showToast(app, { tone: "info", text });
      },
    });
    return undo;
  },
};
