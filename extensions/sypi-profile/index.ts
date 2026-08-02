/**
 * sypi-profile — active-context switcher + profile editor.
 *
 * Bare `/profile` opens a centered profile board. Direct names switch and
 * reload. Focused modules own board, editor, lifecycle, settings, commands,
 * and seed migration behavior.
 */
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import type { AutocompleteItem } from "@synthryn/sypi-tui";
import { listProfiles, readProfile } from "./deps.ts";
import { editProfile } from "./editor.ts";
import { switchProfile } from "./editor-model.ts";
import { createProfile } from "./lifecycle.ts";
import {
  buildProfileMenu,
  NEW_PROFILE_ROW,
  pickProfileBoard,
  profileSummary,
} from "./profile-board.ts";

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

export default function (_pi: ExtensionAPI): void {}
