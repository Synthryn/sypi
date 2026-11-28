/** Whether a key press is the `?` that opens the shortcut sheet: typed into an empty composer, setting on. */
export function opensCheatsheet(
  event: { readonly key: string; readonly modifiers: readonly string[] },
  draft: string,
  enabled: boolean,
): boolean {
  return (
    enabled && draft === "" && event.key === "?" && event.modifiers.every((mod) => mod === "shift")
  );
}

export { CHEATSHEET_OPEN } from "./model.ts";
