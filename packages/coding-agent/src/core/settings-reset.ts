/**
 * Reset-to-defaults: wipe global configuration on disk (settings, profiles,
 * subagent roster, statusline order, keybindings), re-seed the bundled
 * profiles, and reload the managers so the change applies now. Stored
 * credentials and permission rulesets are deliberately kept — the confirm
 * text names both.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { updateAtomicStateObject } from "./atomic-state.ts";
import { seedStartupProfiles } from "./startup-bootstrap.ts";
import { resetSubagentRoster } from "./subagent-roster-seed.ts";

/** The live managers the reset must reload after wiping configuration. */
export interface SettingsResetDeps {
  agentDir: string;
  settingsManager: { reload(): Promise<void> };
  keybindings: { reload(): void };
  session: { reload(): Promise<void> };
  themeController: { applyFromSettings(): Promise<void> };
}

export type SettingsResetResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

export async function resetToDefaults(deps: SettingsResetDeps): Promise<SettingsResetResult> {
  const settingsPath = path.join(deps.agentDir, "settings.json");
  const keybindingsPath = path.join(deps.agentDir, "keybindings.json");
  const profilesDirectory = path.join(deps.agentDir, "profiles");
  let stage = "remove saved settings";
  try {
    for (const file of [settingsPath, keybindingsPath]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    if (fs.existsSync(profilesDirectory)) {
      for (const entry of fs.readdirSync(profilesDirectory)) {
        if (entry.endsWith(".json")) fs.unlinkSync(path.join(profilesDirectory, entry));
      }
    }
    stage = "reset the subagent roster";
    resetSubagentRoster(deps.agentDir);
    stage = "restore the active profile";
    updateAtomicStateObject(path.join(deps.agentDir, "state.json"), (state) => ({
      ...state,
      activeProfile: "trusted",
    }));
    stage = "seed default profiles";
    seedStartupProfiles(deps.agentDir);
    stage = "reload settings";
    await deps.settingsManager.reload();
    stage = "reload keybindings";
    deps.keybindings.reload();
    stage = "reload the session";
    await deps.session.reload();
    stage = "apply the default theme";
    await deps.themeController.applyFromSettings();
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: `settings: reset failed during ${stage} — ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
