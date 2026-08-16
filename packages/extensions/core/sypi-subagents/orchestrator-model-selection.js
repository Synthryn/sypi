import {
  confirmSubagentModelSelection,
  isSubagentModelSelectionConfirmed,
  readResolvedSubagentRosterPrefs,
  setSubagentRoleOverride,
} from "@synthryn/sypi-coding-agent/extension-api";
import { selectOrchestratorModelLevels } from "./ui.js";
const pendingSelections = new Map();
/** Ask once for the model tiers used by the built-in orchestrator roles. */
export async function ensureOrchestratorModelSelection(ctx, profile, configuredModel) {
  const pending = pendingSelections.get(profile);
  if (pending !== undefined) return pending;
  const selection = selectAndSave(ctx, profile, configuredModel);
  pendingSelections.set(profile, selection);
  try {
    return await selection;
  } finally {
    if (pendingSelections.get(profile) === selection) pendingSelections.delete(profile);
  }
}
async function selectAndSave(ctx, profile, configuredModel) {
  if (isSubagentModelSelectionConfirmed(profile)) return true;
  const prefs = readResolvedSubagentRosterPrefs(profile);
  const profileModel = prefs.presets[prefs.preset]?.roles.orchestrator?.model.model;
  const selectedModel = configuredModel ?? profileModel;
  if (selectedModel !== undefined && selectedModel !== "") {
    confirmSubagentModelSelection(profile);
    return true;
  }
  // Print and RPC sessions have no safe modal surface. Keep the configured
  // model and let the first interactive orchestrator use ask later.
  if (ctx.mode !== "tui" || !ctx.hasUI) return true;
  const selection = await selectOrchestratorModelLevels(ctx);
  if (selection === undefined) {
    ctx.ui.notify("orchestrator: model selection cancelled", "warning");
    return false;
  }
  const levels = [
    { model: selection.scout, roles: ["scout"] },
    { model: selection.builder, roles: ["builder"] },
    {
      model: selection.strong,
      roles: ["specialist", "generalist", "orchestrator"],
    },
  ];
  for (const level of levels) {
    const model = level.model;
    if (model === undefined) continue;
    for (const role of level.roles) {
      setSubagentRoleOverride(profile, role, (current) => ({
        ...current,
        model,
      }));
    }
  }
  confirmSubagentModelSelection(profile);
  ctx.ui.notify("orchestrator: model levels saved", "info");
  return true;
}
