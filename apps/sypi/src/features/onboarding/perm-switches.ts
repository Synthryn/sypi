import { sandboxMode } from "../../config/domains/command-safety.ts";
import { requireTrust } from "../../config/domains/project-config.ts";
import type { Settings } from "../../config/settings.ts";

/** The permissions step's switches as they stand. */
export interface PermSwitches {
  /** The command sandbox is on, in any mode but `off`. */
  readonly sandbox: boolean;
  /** SyPi asks before it opens a folder for the first time. */
  readonly trust: boolean;
}

export const permSwitches = (settings: Settings): PermSwitches => ({
  sandbox: settings.effective(sandboxMode).value !== "off",
  trust: settings.effective(requireTrust).value,
});

/**
 * Flips one switch and says how all of them stand then; one that could not be saved stays. The
 * sandbox goes between `off` and `auto`, which sandboxes wherever the operating system has the tool
 * and never blocks commands where it has not.
 */
export function flipSwitch(settings: Settings, which: keyof PermSwitches): PermSwitches {
  const on = permSwitches(settings)[which];
  if (which === "sandbox") settings.set(sandboxMode, on ? "off" : "auto", "global");
  else settings.set(requireTrust, !on, "global");
  return permSwitches(settings);
}
