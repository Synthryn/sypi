import { createElement } from "react";
import type { ActionSpec } from "../../actions/registry.ts";
import { copyObservers } from "../tool-cards/copy.ts";
import type { Feature } from "../feature.ts";
import { createToastHub, type ToastRequest, type ToastTone } from "./hub.ts";
import { ToastStack } from "./view.tsx";
import { watchJobs } from "./watch.ts";

export const TOAST_SHOW = "toast.show";
const TONES: readonly ToastTone[] = ["info", "success", "warning", "danger"];

/**
 * `toast.show`'s argument: plain text, or a JSON object `{ "text", "tone", "title", "actionId",
 * "argument", "durationMs" }` for the full request (a package button or a key can send either).
 */
export function parseToast(argument: string): ToastRequest | undefined {
  const text = argument.trim();
  if (!text.startsWith("{")) return text === "" ? undefined : { text };
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return undefined;
    const field = (key: string): string | undefined => {
      const item = (value as Record<string, unknown>)[key];
      return typeof item === "string" ? item : undefined;
    };
    const body = field("text");
    if (body === undefined || body === "") return undefined;
    const tone = TONES.find((candidate) => candidate === field("tone"));
    const title = field("title");
    const actionId = field("actionId");
    const argumentText = field("argument");
    const ms = (value as Record<string, unknown>)["durationMs"];
    return {
      text: body,
      ...(tone === undefined ? {} : { tone }),
      ...(title === undefined ? {} : { title }),
      ...(actionId === undefined ? {} : { actionId }),
      ...(argumentText === undefined ? {} : { argument: argumentText }),
      ...(typeof ms === "number" && ms >= 0 ? { durationMs: ms } : {}),
    };
  } catch {
    return undefined;
  }
}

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
