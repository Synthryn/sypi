/**
 * sypi-profile — active-context switcher + profile editor.
 *
 * Bare `/profile` opens a centered profile board. Direct names switch and
 * reload. Focused modules own board, editor, lifecycle, settings, commands,
 * and seed migration behavior.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import type { AutocompleteItem } from "@synthryn/sypi-tui";
import { isStaleContextError, listProfiles, readProfile } from "./deps.ts";
import { editProfile } from "./editor.ts";
import { switchProfile } from "./editor-model.ts";
import { createProfile } from "./lifecycle.ts";
import {
  buildProfileMenu,
  NEW_PROFILE_ROW,
  pickProfileBoard,
  profileSummary,
} from "./profile-board.ts";
import { reportProfileDiagnostics, seedProfiles, stateUnreadable } from "./seeds.ts";

export {
  buildProfileMenu,
  createProfileEditorBoard,
  createProfilePicker,
  groupEditorRows,
  NEW_PROFILE_ROW,
  profileFault,
  profileSummary,
  type ProfileMenu,
  type ProfileMenuBuildOptions,
} from "./profile-board.ts";
export {
  buildEditorRows,
  commandsSummary,
  createProfileEditorInventory,
  fieldValueLabel,
  knownExtensions,
  mcpServerOn,
  type ProfileEditorInventory,
  profileValueDescription,
  settingsSummary,
  toggleMcpServer,
  updateProfile,
} from "./editor-model.ts";
export { type DeleteOutcome, profileNameProblem } from "./lifecycle.ts";
export { commandState, editableCommandNames } from "./commands-board.ts";
export { blockRows, fieldRows } from "./settings-board.ts";
export {
  bundledProfileBody,
  reportProfileDiagnostics,
  retireLegacyPresets,
  seedProfiles,
  SHIPPED_PROFILES,
  stateUnreadable,
} from "./seeds.ts";

/** Compatibility workspace entry retained while its remaining editor pieces move into Settings. */
export function profileArgumentCompletions(prefix: string): AutocompleteItem[] | null {
  const names: AutocompleteItem[] = listProfiles()
    .filter((name) => name.startsWith(prefix))
    .map((name) => ({
      value: name,
      label: name,
      description: profileSummary(readProfile(name)),
    }));
  return names.length > 0 ? names : null;
}

/** Open the legacy workspace only through an explicit host integration. */
export async function openProfileWorkspaceCommand(
  args: string,
  ctx: Parameters<typeof switchProfile>[1],
  registered: readonly string[],
): Promise<void> {
  const trimmed = args.trim();
  if (trimmed !== "") {
    await switchProfile(trimmed, ctx);
    return;
  }
  const menu = buildProfileMenu(ctx.cwd);
  const chosen = await pickProfileBoard(ctx, menu.items, menu.activeIndex);
  if (chosen === undefined || chosen === "") return;
  const opened = chosen === NEW_PROFILE_ROW ? await createProfile(ctx) : chosen;
  if (opened !== undefined) await editProfile(opened, ctx, registered);
}

export default function (pi: ExtensionAPI): void {
  let warnedUnreadableState = false;
  let reportedDiagnostics = false;
  pi.on("session_start", async (_event, ctx) => {
    // Defer seeding a tick past first paint; it is not needed for the first
    // turn, and the tick preserves the original ordering.
    setTimeout(() => {
      // Seeding can end in a reload, which invalidates this captured ctx before
      // the tick runs - and every read of it throws, taking the process with it.
      // The replacement session fires its own session_start, so bailing here
      // loses nothing; the flags stay unset so it reports there instead.
      try {
        seedProfiles();
        if (!warnedUnreadableState && stateUnreadable()) {
          ctx.ui.notify(
            "profile: state.json unreadable — keeping last active profile, not resetting to default",
            "warning",
          );
          warnedUnreadableState = true;
        }
        // After seeding, so a genuine first run has a profile to diagnose.
        if (!reportedDiagnostics) {
          reportProfileDiagnostics((message, level) => ctx.ui.notify(message, level), ctx.cwd);
          reportedDiagnostics = true;
        }
      } catch (error) {
        if (!isStaleContextError(error)) throw error;
      }
    }, 0);
  });
}
