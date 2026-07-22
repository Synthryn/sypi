/**
 * jardopi-subagents/ui — the roster view/edit surface, folded into the
 * `/agents` picker's `e` action (the standalone `/roster` command is
 * gone).
 *
 * `editRoster` flows centered `pickValue` boards over the roster config: pick an
 * agent, then edit its model or effort, or add/remove custom models; the top
 * level also switches the active preset. Every drill-in is a centered card
 * floating over the transcript (matching the `/agents` board it opens from), and
 * the custom-model entry runs through a centered `runForm` input. The model
 * picker offers ONLY models whose
 * provider is currently authed (auth gating) plus the agent's own authed
 * custom models. Effort options are the effort level set. Edits persist per
 * profile through the per-extension store (roster.ts). `rosterTableText`
 * renders the table for the non-interactive `/agents` fallback.
 *
 * The `tools` row edits the role's `tools:` allowlist for the active
 * profile: a toggle picker (injected `ToolsEditor` from index.ts, where the TUI
 * primitives live) over the known tool names, written back into the roster `.md`
 * file's frontmatter (map- vs flat-form per `rewriteToolsFrontmatter`) and
 * marked hand-edited in the seed sidecar so reconcile never clobbers it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SelectItem } from "@earendil-works/pi-tui";
import { activeProfile, DEFAULT_PROFILE, pickValue } from "../../core/index.ts";
// Heavy tui component — type-only in the barrel (T-357); the value is deep-imported.
import { runForm } from "../../core/tui/form.ts";
import {
  EFFORT_LEVELS,
  type FallbackStep,
  parseAgentDef,
  resolveTools,
  rewriteToolsFrontmatter,
  rosterDir,
  type ToolsSpec,
} from "./agentdefs.ts";
import { type AuthMap, gateOfferedModels, providerAuthed, readAuthMap } from "./auth.ts";
import {
  isRoleId,
  readPrefs,
  ROLE_IDS,
  type RoleConfig,
  type RoleId,
  setRoleOverride,
  updatePrefs,
} from "./roster.ts";

/** Map plain option strings to centered-picker items (value === label). */
function asItems(values: readonly string[]): SelectItem[] {
  return values.map((value) => ({ value, label: value }));
}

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
 * Which list a tools-toggle pane is editing, so the pane can NAME its
 * scope instead of silently saving to one profile. `profile` is the list the
 * save lands in (`DEFAULT_PROFILE` = the shared base list); `editingBase` marks
 * the base pane; `canEditBase` enables the "edit base list" affordance (offered
 * only when the active profile is not the base, so removing a tool everywhere
 * is one keystroke away).
 */
export interface ToolsPickScope {
  roleId: string;
  profile: string;
  editingBase: boolean;
  canEditBase: boolean;
}

/**
 * The outcome of a tools-toggle pane: save the checked set, switch to
 * editing the shared base list, or cancel. A discriminated result (not a bare
 * `string[] | undefined`) so "edit base" is unambiguous from an empty save.
 */
export type ToolsPickResult =
  | { kind: "save"; tools: string[] }
  | { kind: "editBase" }
  | { kind: "cancel" };

/**
 * The tool-allowlist editing seam, injected from index.ts where the TUI
 * primitives + seed sidecar live. `knownTools` is the offered toggle set (live
 * registry ∪ builtins); `pickTools` runs the toggle picker (pre-checked from
 * `checked`, its title/hint naming `scope`) and resolves a `ToolsPickResult`;
 * `markEdited` anchors the file in the seed sidecar after a write. Absent = the
 * `tools` row is hidden (the legacy `editRoster` path + tests that don't drive
 * tools).
 */
export interface ToolsEditor {
  knownTools: readonly string[];
  pickTools: (
    options: readonly string[],
    checked: readonly string[],
    scope: ToolsPickScope,
  ) => Promise<ToolsPickResult>;
  markEdited: (fileName: string) => void;
}

/** Do two tool lists hold the same names (order-independent)? */
function sameTools(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((name) => set.has(name));
}

/**
 * The pre-checked list a scope shows: the shared base list itself when editing
 * base (the flat list, or a map's `base` key) — resolved directly, NOT via
 * `resolveTools(DEFAULT_PROFILE)`, which would fall to an explicit `personal`
 * key if one existed — else the active profile's resolved list.
 */
function currentToolsFor(
  tools: ToolsSpec | undefined,
  profile: string,
  editingBase: boolean,
): string[] {
  if (editingBase) {
    if (tools === undefined) return [];
    return Array.isArray(tools) ? [...tools] : [...(tools["base"] ?? [])];
  }
  return resolveTools(tools, profile) ?? [];
}

/**
 * Edit the role's `tools:` allowlist (scope-named per profile): toggle the
 * known tools (any already-declared tool the live registry doesn't know is
 * still offered, pre-checked, so a save never silently drops it), then rewrite
 * the roster `.md` frontmatter and anchor the file in the seed sidecar. The
 * pane names the scope it saves to; from a non-base profile the user can switch
 * to editing the shared base list (to remove a tool everywhere) without leaving
 * the pane. A no-op change writes nothing.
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
  let spec: ToolsSpec | undefined;
  try {
    spec = parseAgentDef(text, roleId).tools;
  } catch {
    ctx.ui.notify(`roster: ${fileName} has malformed frontmatter — cannot edit tools`, "error");
    return;
  }
  const canEditBase = profile !== DEFAULT_PROFILE;
  let editingBase = false;
  for (;;) {
    const scopeProfile = editingBase ? DEFAULT_PROFILE : profile;
    const current = currentToolsFor(spec, scopeProfile, editingBase);
    const options = [...current, ...editor.knownTools.filter((tool) => !current.includes(tool))];
    const result = await editor.pickTools(options, current, {
      roleId,
      profile: scopeProfile,
      editingBase,
      canEditBase,
    });
    if (result.kind === "cancel") return;
    if (result.kind === "editBase") {
      editingBase = true;
      continue;
    }
    const chosen = result.tools;
    const scopeLabel = editingBase ? "base list" : `profile ${scopeProfile}`;
    if (sameTools(chosen, current)) {
      ctx.ui.notify(`roster: ${roleId} tools unchanged (${scopeLabel})`, "info");
      return;
    }
    const next = rewriteToolsFrontmatter(text, scopeProfile, chosen);
    if (next === undefined) {
      ctx.ui.notify(`roster: ${fileName} could not be rewritten — left untouched`, "error");
      return;
    }
    writeFileSync(path, next);
    editor.markEdited(fileName);
    ctx.ui.notify(
      `roster: ${roleId} tools -> ${chosen.length === 0 ? "(none)" : chosen.join(", ")} (${scopeLabel})`,
      "info",
    );
    return;
  }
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
  const action = await pickValue(
    ctx,
    asItems([
      "change model",
      `change effort (${config.model.effort ?? "model default"})`,
      ...toolsOption,
      "add custom model",
      ...removeOption,
    ]),
    undefined,
    "centered",
  );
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
    const choice = await pickValue(ctx, asItems(options), undefined, "centered");
    if (choice === undefined) return;
    const step = parseModelKey(choice);
    if (step === undefined) return;
    // the model override now persists to `profile.subagents` (profile-
    // first); spreading the current entry preserves any per-role effort override.
    setRoleOverride(profile, roleId, (cur) => ({ ...cur, model: choice }));
    ctx.ui.notify(`roster: ${roleId} model -> ${choice} (profile ${profile})`, "info");
    return;
  }

  if (action.startsWith("change effort")) {
    const choice = await pickValue(
      ctx,
      asItems(["(model default)", ...EFFORT_LEVELS]),
      undefined,
      "centered",
    );
    if (choice === undefined) return;
    // the effort override now persists to `profile.subagents` (profile-
    // first). "(model default)" clears the override so the role falls back to
    // its `.md` effort; the current model override (if any) is preserved.
    setRoleOverride(profile, roleId, (cur) => {
      if (choice === "(model default)") return cur.model === undefined ? {} : { model: cur.model };
      if ((EFFORT_LEVELS as readonly string[]).includes(choice)) {
        return { ...cur, effort: choice as (typeof EFFORT_LEVELS)[number] };
      }
      return cur;
    });
    ctx.ui.notify(`roster: ${roleId} effort -> ${choice} (profile ${profile})`, "info");
    return;
  }

  if (action === "add custom model") {
    // Centered text entry (runForm) — escape aborts cleanly (no side effect);
    // a non-empty but malformed key still reports the same validation error.
    const form = await runForm(
      ctx,
      [{ kind: "input", key: "model", title: `Custom model for ${roleId} (provider/model)` }],
      undefined,
      "centered",
    );
    if (form.aborted) return;
    const key = form.values["model"] ?? "";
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
    const choice = await pickValue(ctx, asItems(config.customModels), undefined, "centered");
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
 *. Top level switches the active preset or drills into a role's
 * model/effort/custom-model edit; all edits persist per profile (roster.ts
 * store). TUI-only; the caller guards for a non-interactive context.
 */
export async function editRoster(ctx: ExtensionContext): Promise<void> {
  const profile = activeProfile(ctx.cwd);
  const prefs = readPrefs(profile);
  const preset = prefs.presets[prefs.preset];
  if (preset === undefined) return;
  const top = await pickValue(
    ctx,
    asItems([
      `preset: ${prefs.preset} (switch)`,
      ...ROLE_IDS.map((id) => `${id} — ${describeStep(preset.roles[id].model)}`),
    ]),
    undefined,
    "centered",
  );
  if (top === undefined) return;
  if (top.startsWith("preset:")) {
    const names = Object.keys(prefs.presets).toSorted();
    const choice = await pickValue(ctx, asItems(names), undefined, "centered");
    if (choice === undefined || prefs.presets[choice] === undefined) return;
    updatePrefs(profile, (current) => ({ ...current, preset: choice }));
    ctx.ui.notify(`roster: preset -> ${choice} (profile ${profile})`, "info");
    return;
  }
  const roleId = top.split(" — ")[0] ?? "";
  if (isRoleId(roleId)) await editRole(ctx, profile, roleId);
}
