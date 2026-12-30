import * as sytui from "@synthryn/sytui";

/** True on the SyTUI build that renamed the control sizes; the published one lacks this export. */
export const RENAMED_SYTUI = "ControlSizeContext" in sytui;

/** A one-of-several toggle group: radios on the renamed build, buttons on the published one. */
export const CHOICE_ROLE = RENAMED_SYTUI ? "radio" : "button";

/**
 * The renamed build's first Tab on a control that has never shown focus only shows it there (a
 * text field shows its caret from the start, so Tab moves on from it at once).
 * Call this where a test's next Tab is meant to move off such a control.
 */
export async function showFocus(user: { keyboard: (keys: string) => unknown }): Promise<void> {
  if (RENAMED_SYTUI) await user.keyboard("{Tab}");
}
