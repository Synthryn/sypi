import * as sytui from "@synthryn/sytui";

/** SyTUI's screen-reader work (linear mode, live text, the snapshot's view) came with this export. */
export const LINEAR_SUPPORTED = "accessibility" in sytui;

/** Why `--linear` cannot start on this build; undefined when it can, or was not given. */
export function linearRefusal(
  overrides: readonly { readonly id: string; readonly raw: string }[],
  supported: boolean = LINEAR_SUPPORTED,
): string | undefined {
  if (supported || !overrides.some((o) => o.id === "appearance.linear" && o.raw === "true"))
    return undefined;
  return "--linear needs a newer SyTUI than this SyPi was built with. --screen-reader talks in plain lines on this one.";
}

/** The saved setting on a build that cannot honour it: said once at start, never a refusal. */
export const LINEAR_UNAVAILABLE =
  "Linear mode (appearance.linear) needs a newer SyTUI than this SyPi was built with.";

/**
 * SyTUI's linear mode leaves the terminal in line mode: keys arrive only after Enter, which then
 * reads as Ctrl+J. Takes raw mode itself and returns the way back.
 */
export function rawForLinear(
  linear: boolean,
  input: Pick<NodeJS.ReadStream, "isTTY" | "setRawMode"> = process.stdin,
): () => void {
  if (!linear || !input.isTTY) return () => undefined;
  input.setRawMode(true);
  return () => void input.setRawMode(false);
}
