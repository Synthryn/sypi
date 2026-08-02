/**
 * sypi-subagents/ui — the roster view/edit surface, folded into the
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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  clampLines,
  DEFAULT_PROFILE,
  pickValue,
  resolveTools,
  resolveActiveProfileName,
  runForm,
  type SubagentAuthMap,
  type SubagentFallbackStep,
  type SubagentRoleConfig,
  type SubagentRoleId,
  type ToolsSpec,
  type ExtensionContext,
  type LineBuilder,
} from "@synthryn/sypi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import {
  EFFORT_LEVELS,
  gateOfferedModels,
  isRoleId,
  parseAgentDef,
  providerAuthed,
  readAuthMap,
  readPrefs,
  rewriteToolsFrontmatter,
  ROLE_IDS,
  rosterDir,
  setRoleOverride,
  updatePrefs,
} from "../../core/subagents/index.ts";
/** Map plain option strings to centered-picker items (value === label). */
function asItems(values: readonly string[]): SelectItem[] {
  return values.map((value) => ({ value, label: value }));
}

/** `provider/model[@effort]` display + storage key for one step. */
export function describeStep(step: SubagentFallbackStep): string {
  const base = `${step.provider ?? "?"}/${step.model}`;
  return step.effort === undefined ? base : `${base}@${step.effort}`;
}

/** Parse a `provider/model` key back into a step (provider = first segment). */
export function parseModelKey(key: string): SubagentFallbackStep | undefined {
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return undefined;
  return { provider: key.slice(0, slash), model: key.slice(slash + 1) };
}

function describeRole(id: SubagentRoleId, config: SubagentRoleConfig): string {
  const chain = config.fallback.map(describeStep).join(" -> ");
  const custom =
    config.customModels.length > 0 ? `  custom: ${config.customModels.join(", ")}` : "";
  return `${id}: ${describeStep(config.model)}${chain === "" ? "" : `  fb: ${chain}`}${custom}`;
}

/** Models offered for one role: authed registry models + authed customs. */
export function offeredModelKeys(
  registry: readonly { provider: string; id: string }[],
  config: SubagentRoleConfig,
  auth: SubagentAuthMap,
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
 * `writeEdited` serializes the rewrite with seed reconciliation. Absent = the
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
  writeEdited: (fileName: string, rewrite: (current: string) => string | undefined) => boolean;
}

/** One row action the `/agents` picker resolves to (undefined = esc/cancel). */
export type AgentAction =
  | { kind: "use"; name: string }
  | { kind: "task"; name: string }
  | { kind: "edit"; name: string };

const PICKER_MAX_VISIBLE = 12;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 24,
};
/** One-line key hint shown under the list. */
export const PICKER_HINT = "enter use · b task · e edit · q/esc close";

/**
 * The picker component: a `SelectList` (Enter → `use`, Esc → cancel) wrapped
 * so `b`/`e` on the hovered row resolve `task`/`edit` instead. The hovered
 * row's settings block renders below the list at the picker's true width.
 */
export function createAgentPicker(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (result: AgentAction | undefined) => void,
  details?: ReadonlyMap<string, LineBuilder>,
  framed: boolean = false,
): Component {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  list.onSelect = (item): void => {
    done({ kind: "use", name: item.value });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    render(width: number): string[] {
      const lines = [...list.render(width)];
      const selected = list.getSelectedItem();
      const build = selected === null ? undefined : details?.get(selected.value);
      if (build !== undefined) {
        const block = build(width);
        if (block.length > 0) lines.push(...block);
      }
      if (!framed) lines.push(PICKER_HINT);
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (data === "b" || data === "e") {
        const item = list.getSelectedItem();
        if (item !== null) done({ kind: data === "b" ? "task" : "edit", name: item.value });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/** Rows visible at once in the tools toggle picker. */
const TOOLS_TOGGLE_MAX_VISIBLE = 14;

/**
 * The tools-toggle pane's title + hint lines, naming the scope it saves to:
 * a role editing its `work` list must not read as editing tools globally.
 */
export function toolsToggleChrome(scope: ToolsPickScope): { title: string; hint: string[] } {
  const title = scope.editingBase
    ? `tools — ${scope.roleId} (base list)`
    : `tools — ${scope.roleId} (${scope.profile} profile)`;
  const scopeNote = scope.editingBase
    ? "saves to the base list (all profiles)"
    : `saves to the "${scope.profile}" list · base list unchanged`;
  const keys = ["space toggle", "enter save"];
  if (scope.canEditBase && !scope.editingBase) keys.push("b edit base list");
  keys.push("q/esc cancel");
  return { title, hint: [scopeNote, keys.join(" · ")] };
}

/**
 * A checkbox toggle list over `options`: space toggles, enter resolves the
 * checked list, esc cancels. Built on `SelectList` (no native multi-select) —
 * a toggle rebuilds the list with fresh labels, preserving the cursor.
 */
export function createToolsToggle(
  options: readonly string[],
  checked: Set<string>,
  scope: ToolsPickScope,
  listTheme: SelectListTheme,
  done: (result: ToolsPickResult) => void,
): Component {
  const chrome = toolsToggleChrome(scope);
  let selectedIndex = 0;
  const build = (): SelectList => {
    const items: SelectItem[] = options.map((name) => ({
      value: name,
      label: `${checked.has(name) ? "[x]" : "[ ]"} ${name}`,
    }));
    const list = new SelectList(items, TOOLS_TOGGLE_MAX_VISIBLE, listTheme);
    list.setSelectedIndex(selectedIndex);
    list.onSelectionChange = (item): void => {
      selectedIndex = options.indexOf(item.value);
    };
    list.onCancel = (): void => done({ kind: "cancel" });
    list.onSelect = (): void =>
      done({ kind: "save", tools: options.filter((name) => checked.has(name)) });
    return list;
  };
  let list = build();
  return {
    render(width: number): string[] {
      return clampLines([chrome.title, ...list.render(width), ...chrome.hint], width);
    },
    handleInput(data: string): void {
      if (data === " ") {
        const item = list.getSelectedItem();
        if (item !== null) {
          if (checked.has(item.value)) checked.delete(item.value);
          else checked.add(item.value);
          list = build();
        }
        return;
      }
      if ((data === "b" || data === "B") && scope.canEditBase && !scope.editingBase) {
        done({ kind: "editBase" });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/** Do two tool lists hold the same names (order-independent)? */
function sameTools(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((name) => set.has(name));
}

/**
 * The pre-checked list a scope shows: the shared base list itself when
 * editing base (resolved directly, not via `resolveTools(DEFAULT_PROFILE)`,
 * which could fall to an explicit `personal` key) — else the active list.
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
 * Edit the role's `tools:` allowlist (scope-named per profile): toggle known
 * tools (an already-declared unknown tool stays pre-checked, so save never
 * drops it), then rewrite the frontmatter and anchor it in the seed sidecar.
 */
async function editRoleTools(
  ctx: ExtensionContext,
  profile: string,
  roleId: SubagentRoleId,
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
    if (
      !editor.writeEdited(fileName, (latest) =>
        rewriteToolsFrontmatter(latest, scopeProfile, chosen),
      )
    ) {
      ctx.ui.notify(`roster: ${fileName} could not be rewritten — left untouched`, "error");
      return;
    }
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
  roleId: SubagentRoleId,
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
 * The folded roster editor — reached via the `/agents` picker `e` action.
 * Top level switches the active preset or drills into a role's
 * model/effort/custom-model edit; all edits persist per profile.
 */
export async function editRoster(ctx: ExtensionContext): Promise<void> {
  const profile = resolveActiveProfileName(ctx.cwd);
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
