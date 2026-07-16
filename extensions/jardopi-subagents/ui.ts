/**
 * jardopi-subagents/ui — the roster view/edit surface (T-058), folded into the
 * `/agents` picker's `e` action (T-086; the standalone `/roster` command is
 * gone).
 *
 * `editRoster` flows `ctx.ui.select` over the roster config: pick an agent,
 * then edit its model or effort, or add/remove custom models; the top level
 * also switches the active preset. The model picker offers ONLY models whose
 * provider is currently authed (T-057 gating) plus the agent's own authed
 * custom models. Effort options are the T-030 level set. Edits persist per
 * profile through the T-031-pattern store (roster.ts). `rosterTableText`
 * renders the table for the non-interactive `/agents` fallback.
 *
 * The `tools` row (T-168) edits the role's `tools:` allowlist for the active
 * profile: a toggle picker (injected `ToolsEditor` from index.ts, where the TUI
 * primitives live) over the known tool names, written back into the roster `.md`
 * file's frontmatter (map- vs flat-form per `rewriteToolsFrontmatter`) and
 * marked hand-edited in the seed sidecar so reconcile never clobbers it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { activeProfile } from "../../core/index.ts";
import {
  EFFORT_LEVELS,
  type FallbackStep,
  parseAgentDef,
  resolveTools,
  rewriteToolsFrontmatter,
  rosterDir,
} from "./agentdefs.ts";
import { type AuthMap, gateOfferedModels, providerAuthed, readAuthMap } from "./auth.ts";
import {
  isRoleId,
  readPrefs,
  ROLE_IDS,
  type RoleConfig,
  type RoleId,
  updatePrefs,
} from "./roster.ts";

/** `provider/model[@effort]` display + storage key for one step. */
export function describeStep(step: FallbackStep): string {
  const base = `${step.provider ?? "?"}/${step.model}`;
  return step.effort === undefined ? base : `${base}@${step.effort}`;
}

/** Parse a `provider/model` key back into a step (provider = first segment). */
export function parseModelKey(key: string): FallbackStep | undefined {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return undefined;
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) };
}

function describeRole(id: RoleId, config: RoleConfig): string {
  const chain = config.fallback.map(describeStep).join(" -> ");
  const custom =
    config.customModels.length > 0 ? `  custom: ${config.customModels.join(", ")}` : "";
  return `${id}: ${describeStep(config.model)}${chain === "" ? "" : `  fb: ${chain}`}${custom}`;
}

/** Models offered for one role: authed registry models + authed customs. */
export function offeredModelKeys(
  registry: readonly { provider: string; id: string }[],
  config: RoleConfig,
  auth: AuthMap,
  now: number,
): string[] {
  const keys = new Set<string>();
  for (const model of gateOfferedModels(registry, auth, now)) {
    keys.add(`${model.provider}/${model.id}`);
  }
  for (const key of config.customModels) {
    const step = parseModelKey(key);
    if (step?.provider !== undefined && providerAuthed(step.provider, auth, now)) keys.add(key);
  }
  return [...keys].toSorted();
}

/**
 * The tool-allowlist editing seam (T-168), injected from index.ts where the TUI
 * primitives + seed sidecar live. `knownTools` is the offered toggle set (live
 * registry ∪ builtins); `pickTools` runs the toggle picker (pre-checked from
 * `checked`) and resolves the chosen list or undefined on cancel; `markEdited`
 * anchors the file in the seed sidecar after a write. Absent = the `tools` row
 * is hidden (the legacy `editRoster` path + tests that don't drive tools).
 */
export interface ToolsEditor {
  knownTools: readonly string[];
  pickTools: (
    options: readonly string[],
    checked: readonly string[],
  ) => Promise<string[] | undefined>;
  markEdited: (fileName: string) => void;
}

/** Do two tool lists hold the same names (order-independent)? */
function sameTools(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((name) => set.has(name));
}

/**
 * Edit the role's `tools:` allowlist for `profile` (T-168): toggle the known
 * tools (any already-declared tool the live registry doesn't know is still
 * offered, pre-checked, so a save never silently drops it), then rewrite the
 * roster `.md` frontmatter and anchor the file in the seed sidecar. A no-op
 * change writes nothing.
 */
async function editRoleTools(
  ctx: ExtensionContext,
  profile: string,
  roleId: RoleId,
  editor: ToolsEditor,
): Promise<void> {
  const fileName = `${roleId}.md`;
  const path = join(rosterDir(), fileName);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    ctx.ui.notify(`roster: ${fileName} not found — cannot edit tools`, "error");
    return;
  }
  let current: string[];
  try {
    current = resolveTools(parseAgentDef(text, roleId).tools, profile) ?? [];
  } catch {
    ctx.ui.notify(`roster: ${fileName} has malformed frontmatter — cannot edit tools`, "error");
    return;
  }
  const options = [...current, ...editor.knownTools.filter((tool) => !current.includes(tool))];
  const chosen = await editor.pickTools(options, current);
  if (chosen === undefined) return;
  if (sameTools(chosen, current)) {
    ctx.ui.notify(`roster: ${roleId} tools unchanged`, "info");
    return;
  }
  const next = rewriteToolsFrontmatter(text, profile, chosen);
  if (next === undefined) {
    ctx.ui.notify(`roster: ${fileName} could not be rewritten — left untouched`, "error");
    return;
  }
  writeFileSync(path, next);
  editor.markEdited(fileName);
  ctx.ui.notify(
    `roster: ${roleId} tools -> ${chosen.length === 0 ? "(none)" : chosen.join(", ")} (profile ${profile})`,
    "info",
  );
}

export async function editRole(
  ctx: ExtensionContext,
  profile: string,
  roleId: RoleId,
  toolsEditor?: ToolsEditor,
): Promise<void> {
  const prefs = readPrefs(profile);
  const preset = prefs.presets[prefs.preset];
  if (preset === undefined) return;
  const config = preset.roles[roleId];
  const removeOption = config.customModels.length > 0 ? ["remove custom model"] : [];
  const toolsOption = toolsEditor !== undefined ? ["tools"] : [];
  const action = await ctx.ui.select(`${roleId} — ${describeStep(config.model)}`, [
    "change model",
    `change effort (${config.model.effort ?? "model default"})`,
    ...toolsOption,
    "add custom model",
    ...removeOption,
  ]);
  if (action === undefined) return;

  if (action === "tools" && toolsEditor !== undefined) {
    await editRoleTools(ctx, profile, roleId, toolsEditor);
    return;
  }

  if (action === "change model") {
    const auth = readAuthMap();
    const options = offeredModelKeys(ctx.modelRegistry.getAvailable(), config, auth, Date.now());
    if (options.length === 0) {
      ctx.ui.notify("roster: no authed providers — log in to a provider first", "warning");
      return;
    }
    const choice = await ctx.ui.select(`Model for ${roleId} (authed only)`, options);
    if (choice === undefined) return;
    const step = parseModelKey(choice);
    if (step === undefined) return;
    updatePrefs(profile, (current) => {
      const active = current.presets[current.preset];
      if (active !== undefined) {
        const effort = active.roles[roleId].model.effort;
        active.roles[roleId].model = effort === undefined ? step : { ...step, effort };
      }
      return current;
    });
    ctx.ui.notify(`roster: ${roleId} model -> ${choice} (profile ${profile})`, "info");
    return;
  }

  if (action.startsWith("change effort")) {
    const choice = await ctx.ui.select(`Effort for ${roleId}`, [
      "(model default)",
      ...EFFORT_LEVELS,
    ]);
    if (choice === undefined) return;
    updatePrefs(profile, (current) => {
      const active = current.presets[current.preset];
      if (active !== undefined) {
        const model = { ...active.roles[roleId].model };
        if (choice === "(model default)") delete model.effort;
        else if ((EFFORT_LEVELS as readonly string[]).includes(choice)) {
          model.effort = choice as (typeof EFFORT_LEVELS)[number];
        }
        active.roles[roleId].model = model;
      }
      return current;
    });
    ctx.ui.notify(`roster: ${roleId} effort -> ${choice} (profile ${profile})`, "info");
    return;
  }

  if (action === "add custom model") {
    const key = (await ctx.ui.input(`Custom model for ${roleId} (provider/model)`)) ?? "";
    if (parseModelKey(key.trim()) === undefined) {
      ctx.ui.notify("roster: custom model must be provider/model", "error");
      return;
    }
    updatePrefs(profile, (current) => {
      const active = current.presets[current.preset];
      const customs = active?.roles[roleId].customModels;
      if (customs !== undefined && !customs.includes(key.trim())) customs.push(key.trim());
      return current;
    });
    ctx.ui.notify(`roster: ${roleId} custom model + ${key.trim()}`, "info");
    return;
  }

  if (action === "remove custom model") {
    const choice = await ctx.ui.select(`Remove custom model from ${roleId}`, config.customModels);
    if (choice === undefined) return;
    updatePrefs(profile, (current) => {
      const active = current.presets[current.preset];
      if (active !== undefined) {
        active.roles[roleId].customModels = active.roles[roleId].customModels.filter(
          (key) => key !== choice,
        );
      }
      return current;
    });
    ctx.ui.notify(`roster: ${roleId} custom model - ${choice}`, "info");
  }
}

/** The roster table as text, for the non-interactive `/agents` fallback. */
export function rosterTableText(profile: string): string {
  const prefs = readPrefs(profile);
  const preset = prefs.presets[prefs.preset];
  if (preset === undefined) return `subagents roster (profile ${profile}) — unavailable`;
  const table = ROLE_IDS.map((id) => describeRole(id, preset.roles[id])).join("\n");
  return `subagents roster (profile ${profile} · preset ${prefs.preset} · routing ${preset.routing})\n${table}`;
}

/**
 * The folded roster editor — reached via the `/agents` picker `e` action
 * (T-086). Top level switches the active preset or drills into a role's
 * model/effort/custom-model edit; all edits persist per profile (roster.ts
 * store). TUI-only; the caller guards for a non-interactive context.
 */
export async function editRoster(ctx: ExtensionContext): Promise<void> {
  const profile = activeProfile(ctx.cwd);
  const prefs = readPrefs(profile);
  const preset = prefs.presets[prefs.preset];
  if (preset === undefined) return;
  const top = await ctx.ui.select(`Roster (preset ${prefs.preset})`, [
    `preset: ${prefs.preset} (switch)`,
    ...ROLE_IDS.map((id) => `${id} — ${describeStep(preset.roles[id].model)}`),
  ]);
  if (top === undefined) return;
  if (top.startsWith("preset:")) {
    const names = Object.keys(prefs.presets).toSorted();
    const choice = await ctx.ui.select("Switch preset", names);
    if (choice === undefined || prefs.presets[choice] === undefined) return;
    updatePrefs(profile, (current) => ({ ...current, preset: choice }));
    ctx.ui.notify(`roster: preset -> ${choice} (profile ${profile})`, "info");
    return;
  }
  const roleId = top.split(" — ")[0] ?? "";
  if (isRoleId(roleId)) await editRole(ctx, profile, roleId);
}
