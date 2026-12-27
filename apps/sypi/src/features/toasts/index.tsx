import { createElement } from "react";
import type { ActionSpec } from "../../actions/registry.ts";
import { copyMessage, copyObservers } from "../tool-cards/copy.ts";
import type { Feature } from "../feature.ts";
import { createToastHub } from "./hub.ts";
import { parseToast } from "./parse.ts";
import { CliToasts } from "./cli.tsx";
import { ToastStack } from "./view.tsx";
import { watchJobs } from "./watch.ts";

const TOAST_SHOW = "toast.show";
const TOAST_FOCUS = "toast.focus";
export { parseToast };

/**
 * Transient notifications: a stack of toasts over the shell (slot `toasts`) that other features
 * fill through `showToast`. It reports copying, a background job ending, and whatever `toast.show`
 * is asked to show; position, duration, count and wording are settings.
 */
export const toastsFeature: Feature = {
  id: "toasts",
  install({ slots, client, app, config, actions }) {
    const { hub, dispose } = createToastHub(app, () => config.get().toasts);
    slots.declare("toasts", () => createElement(ToastStack, { hub }));
    slots.declare("toasts", () => createElement(CliToasts, { hub }), "minimal");
    const show: ActionSpec["run"] = (argument) => {
      const request = argument === undefined ? undefined : parseToast(argument);
      if (request === undefined) return { ok: false, reason: "name the text to show" };
      hub.show(request);
      return undefined;
    };
    const undoAction = actions.provide({ id: TOAST_SHOW, run: show });
    const undoFocus = actions.provide({ id: TOAST_FOCUS, run: () => hub.focusNewest() });
    const undoCopy = copyObservers.add((_text, outcome) => {
      const text = copyMessage(outcome, config.get().toasts);
      const tone = { copied: "success", tmux: "success", sent: "info", failed: "danger" } as const;
      if (text !== "") hub.show({ tone: tone[outcome.kind], text });
    });
    const stopJobs = watchJobs({ client, app, config });
    return () => {
      stopJobs();
      undoCopy();
      undoFocus();
      undoAction();
      dispose();
    };
  },
};
