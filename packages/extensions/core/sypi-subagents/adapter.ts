import { join } from "node:path";
import {
  type ExtensionAPI,
  type ExtensionContext,
  type SubagentAgentRecord,
  type SubagentAgentDef,
  projectStateDir,
  resolveActiveProfileName,
  resolveSubagentProfile,
  activeSubagentRouting,
  AgentManager,
  createSubagentCooldownRegistry,
  createSubagentQuirkRegistry,
  launchChild,
  loadAllSubagentDefinitions,
  loadSubagentDefinitions,
  mergeSubagentWorktree,
  noteSubagentExhaustion,
  projectSubagentAgentsDir,
  pruneSubagentWorktree,
  readSubagentAuthMap,
  renderPill,
  resolveSpawnDef,
  DEFAULT_SUBAGENT_SETTINGS,
  type SubagentSettings,
  describeSubagentCatalogMiss,
  runSubagentGit,
  subagentRosterDir,
  subagentWorktreeToken,
} from "@synthryn/sypi-coding-agent/extension-api";

import type { SubagentWiring } from "./index.ts";

async function heuristicSummary(record: SubagentAgentRecord): Promise<string> {
  const words = record.task.trim().split(/\s+/).slice(0, 4).join(" ");
  return words === "" ? "working" : `working: ${words}`;
}

// Session-scoped "authed but engine unavailable" markers.
const quirks = createSubagentQuirkRegistry();

// Session-scoped runtime-exhaustion markers: a child failing on a
// quota/rate-limit signal cools its provider down until the TTL resets.
const cooldowns = createSubagentCooldownRegistry();

/**
 * What a def will ACTUALLY run as, resolved through the same seam a real
 * spawn uses (alias + auth walk + cooldowns + backstop) — not a bare
 * registry lookup, which misses sypi's short alias refs.
 */
export function effectiveModelFor(ctx: ExtensionContext, def: SubagentAgentDef): string {
  if (def.model === undefined || def.model === "") return "";
  let resolved: SubagentAgentDef | string;
  try {
    resolved = resolveSpawnDef(def, {
      auth: readSubagentAuthMap(),
      routing: activeSubagentRouting(ctx.cwd, ctx.isProjectTrusted()),
      sessionProvider: ctx.model?.provider ?? "",
      quirks,
      cooldowns,
    });
  } catch {
    return "no authed provider";
  }
  if (typeof resolved === "string") return "no authed provider";
  const ref = resolved.model ?? "";
  if (ref === "" || ref === def.model) return "";
  return resolved.effort !== undefined && resolved.effort !== def.effort
    ? `${ref} · effort ${resolved.effort}`
    : ref;
}

/** A miss names every catalog consulted, so "unresolved" is a diagnosis. */
async function describeUnresolvedModel(reference: string): Promise<string> {
  return describeSubagentCatalogMiss(reference);
}

/** Apply a roster model and effort to the live session during "become". */
export async function applyPersonaReal(
  api: ExtensionAPI,
  def: SubagentAgentDef,
  ctx: ExtensionContext,
): Promise<string> {
  const notes: string[] = [];
  if (def.model !== undefined && def.model !== "") {
    const slash = def.model.indexOf("/");
    const model =
      slash > 0
        ? ctx.modelRegistry.find(def.model.slice(0, slash), def.model.slice(slash + 1))
        : undefined;
    if (model === undefined) notes.push(await describeUnresolvedModel(def.model));
    else
      notes.push(
        (await api.setModel(model)) ? `model ${def.model}` : `model ${def.model} unavailable`,
      );
  }
  if (def.effort !== undefined) {
    api.setThinkingLevel(def.effort);
    notes.push(`effort ${def.effort}`);
  }
  return notes.join(", ");
}

export const realWiring: SubagentWiring = {
  loadDefs: loadAllSubagentDefinitions,
  diagnostics: (cwd, projectTrusted) => {
    const projectAgents = projectSubagentAgentsDir(cwd, projectTrusted);
    const dirs =
      projectAgents === undefined ? [subagentRosterDir()] : [subagentRosterDir(), projectAgents];
    return loadSubagentDefinitions(dirs).diagnostics;
  },
  resolveDef: (def, ctx) =>
    resolveSpawnDef(def, {
      auth: readSubagentAuthMap(),
      routing: activeSubagentRouting(ctx.cwd, ctx.isProjectTrusted()),
      sessionProvider: ctx.model?.provider ?? "",
      quirks,
      cooldowns,
    }),
  managerFor: (cwd, onPill, report, hooks, projectTrusted = false, settingsFor) => {
    const settings = (): SubagentSettings => settingsFor?.() ?? DEFAULT_SUBAGENT_SETTINGS;
    return new AgentManager({
      repoRoot: cwd,
      worktreeRoot: join(projectStateDir("subagents", cwd), "worktrees"),
      git: runSubagentGit,
      launch: (record, def, onTail, onControl) => {
        const handle = launchChild(
          record,
          def,
          report,
          onTail,
          onControl,
          resolveActiveProfileName(cwd, projectTrusted),
          loadAllSubagentDefinitions(cwd, projectTrusted),
          resolveSubagentProfile(cwd, projectTrusted),
        );
        void handle.wait.then((outcome) => noteSubagentExhaustion(cooldowns, def, outcome));
        const finished = hooks?.onFinish;
        if (finished !== undefined) {
          // AgentManager attaches its settlement handler after launch returns.
          // Defer the UI hook one microtask so it observes the committed
          // terminal record, including cancellation and parsed result data.
          void handle.wait.then((outcome) => queueMicrotask(() => finished(record, outcome)));
        }
        return handle;
      },
      summarize: heuristicSummary,
      now: () => Date.now(),
      idFor: (ordinal) => `agent-${ordinal + 1}`,
      token: subagentWorktreeToken,
      mergeWorktree: (record) => mergeSubagentWorktree(record, cwd),
      pruneWorktree: (record) => pruneSubagentWorktree(record, cwd),
      onChange: (records) => onPill(renderPill(records)),
      maxConcurrent: () => settings().maxConcurrent,
      shutdownWaitMs: () => settings().shutdownWaitMs,
      preserveCancelledWorktrees: () => settings().preserveCancelledWorktrees,
      activityTailLines: () => settings().activityTailLines,
      // Spread (not assign undefined) so exactOptionalPropertyTypes stays happy.
      ...(hooks === undefined
        ? {}
        : { onPermissionRequest: hooks.onPermissionRequest, onMessage: hooks.onMessage }),
    });
  },
  applyPersona: applyPersonaReal,
};
