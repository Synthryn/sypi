import type {
  PluginHostDialogAsk,
  PluginHostDialogOption,
  PluginHostDialogValue,
} from "../../protocol/src/plugin-host-contract.ts";
import { isRecord } from "./text.ts";

type Common = Pick<PluginHostDialogAsk, "message" | "timeoutSeconds">;

/** A dialog that picks one option, or several with `multiple`. Needs the `dialog.ask` capability. */
export const selectDialog = (
  title: string,
  options: readonly PluginHostDialogOption[],
  more: Common & { readonly multiple?: boolean } = {},
): PluginHostDialogAsk => ({ kind: "dialog.ask", dialog: "select", title, options, ...more });

/** A yes/no dialog; the value's `confirmed` tells which button was pressed. */
export const confirmDialog = (
  title: string,
  more: Common & { readonly confirmLabel?: string; readonly declineLabel?: string } = {},
): PluginHostDialogAsk => ({ kind: "dialog.ask", dialog: "confirm", title, ...more });

/** A dialog that takes a line of text, returned as the value's `text`. */
export const inputDialog = (title: string, more: Common = {}): PluginHostDialogAsk => ({
  kind: "dialog.ask",
  dialog: "input",
  title,
  ...more,
});

/** The value of an executed `dialog.ask` effect; throws when the host sent something else. */
export function expectDialogValue(value: unknown): PluginHostDialogValue {
  if (isRecord(value)) {
    const { outcome, selected, text, confirmed } = value;
    if (
      (outcome === "answered" ||
        outcome === "skipped" ||
        outcome === "timed-out" ||
        outcome === "unavailable") &&
      Array.isArray(selected) &&
      selected.every((label): label is string => typeof label === "string") &&
      (typeof text === "string" || text === null)
    )
      return { outcome, selected, text, ...(typeof confirmed === "boolean" ? { confirmed } : {}) };
  }
  throw new TypeError("Not a dialog value");
}
