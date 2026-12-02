/**
 * Whether an edit is the `?` that opens the shortcut sheet: a lone `?` typed into an empty composer,
 * setting on. Judged on the edit, not the key press: two keys typed back to back (`/?`) reach the
 * key handler before the first one has been applied to the draft.
 */
export function opensCheatsheet(before: string, after: string, enabled: boolean): boolean {
  return enabled && before === "" && after === "?";
}

export { CHEATSHEET_OPEN } from "./model.ts";
