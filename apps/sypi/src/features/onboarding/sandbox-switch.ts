import { sandboxMode } from "../../config/domains/command-safety.ts";
import type { Settings } from "../../config/settings.ts";

/** Whether the command sandbox is on, in any mode but `off`. */
export const sandboxOn = (settings: Settings): boolean =>
  settings.effective(sandboxMode).value !== "off";

/**
 * Flip the sandbox between `off` and `auto`, which sandboxes wherever the operating system has the
 * tool and never blocks commands where it has not. False when the setting could not be saved.
 */
export const toggleSandbox = (settings: Settings): boolean =>
  settings.set(sandboxMode, sandboxOn(settings) ? "off" : "auto", "global").ok;
