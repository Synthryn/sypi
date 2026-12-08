import { createElement } from "react";
import type { ActionSpec } from "../../actions/registry.ts";
import { copyObservers } from "../tool-cards/copy.ts";
import type { Feature } from "../feature.ts";
import { createToastHub } from "./hub.ts";
import { parseToast } from "./parse.ts";
import { MinimalToasts } from "./minimal.tsx";
import { ToastStack } from "./view.tsx";
import { watchJobs } from "./watch.ts";

export const TOAST_SHOW = "toast.show";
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
    slots.declare("toasts", () => createElement(ToastStack, { queue: hub.queue }));
    slots.declare("toasts", () => createElement(MinimalToasts, { queue: hub.queue }), "minimal");
    const show: ActionSpec["run"] = (argument) => {
      const request = argument === undefined ? undefined : parseToast(argument);
      if (request === undefined) return { ok: false, reason: "name the text to show" };
      hub.show(request);
      return undefined;
    };
    const undoAction = actions.provide({ id: TOAST_SHOW, title: "Show a toast", run: show });
    const undoCopy = copyObservers.add(() => {
      const text = config.get().toasts.copied;
      if (text !== "") hub.show({ tone: "success", text });
    });
    const stopJobs = watchJobs({ client, app, config });
    return () => {
      stopJobs();
      undoCopy();
      undoAction();
      dispose();
    };
  },
};
