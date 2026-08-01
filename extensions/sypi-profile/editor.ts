import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import {
  activeProfile,
  gateAllows,
  incleanFillerEnabled,
  readProfile,
  setGateEntry,
} from "./deps.ts";
import { commandsBoard } from "./commands-board.ts";
import {
  applyActiveProfile,
  buildEditorRows,
  createProfileEditorInventory,
  EFFORT_LEVELS,
  gateItems,
  inputField,
  knownPresets,
  knownRulesets,
  mcpServerOn,
  pickField,
  pickIncleanFiller,
  type ProfileEditorInventory,
  profileExtensionNames,
  profileFieldResolver,
  switchProfile,
  toggleLoop,
  toggleMcpServer,
  updateProfile,
} from "./editor-model.ts";
import { createProfile, deleteProfile, resetToDefaults } from "./lifecycle.ts";
import { editorBoard, profileFault } from "./profile-board.ts";
import { settingsBoard } from "./settings-board.ts";

/** Run one editor row's sub-picker; returns whether the profile was written. */
async function editDomain(
  name: string,
  key: string,
  ctx: ExtensionCommandContext,
  registered: readonly string[],
  inventory: ProfileEditorInventory,
): Promise<boolean> {
  const profile = readProfile(name);
  if (profile === undefined) return false;
  switch (key) {
    case "settings":
      return settingsBoard(name, ctx);
    case "commands":
      return commandsBoard(name, ctx, registered);
    case "extensions":
      return toggleLoop(
        ctx,
        () =>
          gateItems(
            profileExtensionNames(readProfile(name) ?? { name }).filter(
              (ext) => ext !== "sypi-profile",
            ),
            readProfile(name)?.extensions,
          ),
        (value) => {
          updateProfile(name, (p) => ({
            ...p,
            extensions: setGateEntry(p.extensions, value, !gateAllows(p.extensions, value)),
          }));
        },
      );
    case "skills":
      return toggleLoop(
        ctx,
        () => gateItems(inventory.skills(), readProfile(name)?.skills),
        (value) => {
          updateProfile(name, (p) => ({
            ...p,
            skills: setGateEntry(p.skills, value, !gateAllows(p.skills, value)),
          }));
        },
      );
    case "mcp": {
      if (Object.keys(profile.mcp ?? {}).length === 0) {
        ctx.ui.notify(
          `no MCP servers configured — add "mcp" entries to sypi/profiles/${name}.json (see /mcp)`,
          "info",
        );
        return false;
      }
      return toggleLoop(
        ctx,
        () => {
          const mcp = readProfile(name)?.mcp;
          return Object.keys(mcp ?? {})
            .toSorted()
            .map((server) => ({
              value: server,
              label: server,
              description: mcpServerOn(mcp, server) ? "on" : "off",
            }));
        },
        (value) => {
          updateProfile(name, (p) => ({ ...p, mcp: toggleMcpServer(p.mcp, value) }));
        },
      );
    }
    case "subagentPreset":
      return pickField(ctx, name, "subagentPreset", knownPresets(), profile.subagentPreset);
    case "effort":
      return pickField(ctx, name, "effort", EFFORT_LEVELS, profile.effort);
    case "permissions":
      return pickField(ctx, name, "permissions", knownRulesets(), profile.permissions);
    case "model":
      return inputField(ctx, name, "model", "provider/model-id", profile.model);
    case "inclean":
      return pickIncleanFiller(ctx, name, incleanFillerEnabled(profile));
    case "reset":
      return resetToDefaults(name, ctx);
    default:
      return false;
  }
}

/**
 * The per-profile editor overlay: rows drill into sub-pickers, Esc closes.
 * Edits to the ACTIVE profile change what must be loaded (extension gate, MCP
 * set, skill paths), so closing after a dirty edit re-applies like a switch.
 */
export async function editProfile(
  name: string,
  ctx: ExtensionCommandContext,
  registered: readonly string[],
): Promise<void> {
  let current = name;
  let dirty = false;
  const inventory = createProfileEditorInventory(ctx.cwd, ctx.isProjectTrusted());
  for (;;) {
    const profile = readProfile(current);
    if (profile === undefined) {
      ctx.ui.notify(`profile: cannot open "${current}" - ${profileFault(current)}`, "error");
      break;
    }
    const rows = buildEditorRows(
      profile,
      {
        extensions: profileExtensionNames(profile),
      },
      profileFieldResolver(current, ctx),
    );
    const chosen = await editorBoard(ctx, current, rows);
    if (chosen === undefined) break;
    if (chosen === "use") {
      await switchProfile(current, ctx);
      return;
    }
    if (chosen === "duplicate") {
      // Editing continues on the copy: duplicating is how you start from
      // something that works, and the next edit is meant for the new one.
      const copy = await createProfile(ctx, current);
      if (copy !== undefined) current = copy;
      continue;
    }
    if (chosen === "delete") {
      const outcome = await deleteProfile(current, ctx);
      if (!outcome.deleted) continue;
      if (outcome.switchedTo !== undefined) await applyActiveProfile(ctx);
      return;
    }
    dirty = (await editDomain(current, chosen, ctx, registered, inventory)) || dirty;
  }
  if (dirty && current === activeProfile(ctx.cwd)) await applyActiveProfile(ctx);
}
