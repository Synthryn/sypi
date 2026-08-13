/**
 * Package-owned roster editor interaction policy.
 *
 * Hosts supply trusted roster persistence and provider authentication. This
 * module owns the centered picker/form transitions so every adapter gets the
 * same keyboard, pointer, cancellation and narrow-width behavior.
 */
import { clampLines } from "./tui/width.ts";
import { pickValue, runForm } from "./tui/selection.ts";
import type { ExtensionContext } from "./extensions/types.ts";
import type { LineBuilder } from "./tui/component.ts";
import { legendLine } from "./tui/legend.ts";
import type { Binding } from "./tui/list-surface-event.ts";
import { SearchablePicker } from "./tui/searchable-picker.ts";
import {
  type Component,
  getKeybindings,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  SelectList,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";

import {
  parseSubagentModelKey,
  type SubagentAuthMap,
  type SubagentEffortLevel,
  type SubagentFallbackStep,
  type SubagentRoleConfig,
  type SubagentRoleId,
  type ToolsSpec,
} from "./subagent-facade.ts";
import { resolveTools } from "./subagent-roster-policy.ts";

export interface SubagentRosterPreferences {
  readonly preset: string;
  readonly presets: Readonly<
    Record<
      string,
      {
        readonly routing: string;
        readonly roles: Readonly<Record<SubagentRoleId, SubagentRoleConfig>>;
      }
    >
  >;
}

export interface SubagentRosterUiHost {
  readonly roleIds: readonly SubagentRoleId[];
  readonly effortLevels: readonly SubagentEffortLevel[];
  readPrefs(profile: string): SubagentRosterPreferences;
  updatePrefs(
    profile: string,
    update: (current: SubagentRosterPreferences) => SubagentRosterPreferences,
  ): void;
  setRoleOverride(
    profile: string,
    role: SubagentRoleId,
    update: (current: { readonly model?: string; readonly effort?: SubagentEffortLevel }) => {
      readonly model?: string;
      readonly effort?: SubagentEffortLevel;
    },
  ): void;
  readAuth(): SubagentAuthMap;
  providerAuthed(provider: string, auth: SubagentAuthMap, now: number): boolean;
  offeredModels(
    registry: readonly { readonly provider: string; readonly id: string }[],
    auth: SubagentAuthMap,
    now: number,
  ): readonly { readonly provider: string; readonly id: string }[];
}

export interface ToolsPickScope {
  readonly roleId: string;
  readonly profile: string;
  readonly editingBase: boolean;
  readonly canEditBase: boolean;
}
export type ToolsPickResult =
  | { readonly kind: "save"; readonly tools: string[] }
  | { readonly kind: "editBase" }
  | { readonly kind: "cancel" };
export interface ToolsEditor {
  readonly knownTools: readonly string[];
  pickTools(
    options: readonly string[],
    checked: readonly string[],
    scope: ToolsPickScope,
  ): Promise<ToolsPickResult>;
  writeEdited(fileName: string, rewrite: (current: string) => string | undefined): boolean;
  readRole?(fileName: string): string | undefined;
  parseTools?(text: string, roleId: SubagentRoleId): ToolsSpec | undefined;
  rewriteTools?(text: string, profile: string, tools: readonly string[]): string | undefined;
}
export type AgentAction =
  | { readonly kind: "use"; readonly name: string }
  | { readonly kind: "task"; readonly name: string }
  | { readonly kind: "edit"; readonly name: string };

const asItems = (values: readonly string[]): SelectItem[] =>
  values.map((value) => ({ value, label: value }));
const AGENT_PICKER_BINDINGS: readonly Binding[] = [
  {
    kind: "move",
    capability: "cursor",
    keys: [
      ["\u001b[A", -1],
      ["\u001b[B", 1],
    ],
    keyHint: "↑↓",
    pointers: ["wheel", "hover"],
    pointerHint: "wheel",
    action: "",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["\r", 0]],
    keyHint: "enter",
    pointers: ["click"],
    pointerHint: "click",
    action: "",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [
      ["b", 0],
      ["e", 0],
    ],
    keyHint: "b task/e edit",
    pointers: [],
    pointerHint: "",
    action: "",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [
      ["q", 0],
      ["\u001b", 0],
    ],
    keyHint: "q/esc",
    pointers: ["outside"],
    pointerHint: "",
    action: "",
  },
];
export const PICKER_HINT = legendLine(AGENT_PICKER_BINDINGS, 50);
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 24,
};

export function describeSubagentStep(step: SubagentFallbackStep): string {
  if (step.model === "")
    return step.effort === undefined ? "configured model" : `configured model@${step.effort}`;
  const base = `${step.provider ?? "?"}/${step.model}`;
  return step.effort === undefined ? base : `${base}@${step.effort}`;
}
function describeRole(id: SubagentRoleId, config: SubagentRoleConfig): string {
  const fallback = config.fallback.map(describeSubagentStep).join(" -> ");
  const custom =
    config.customModels.length === 0 ? "" : `  custom: ${config.customModels.join(", ")}`;
  return `${id}: ${describeSubagentStep(config.model)}${fallback === "" ? "" : `  fb: ${fallback}`}${custom}`;
}
export function offeredSubagentModelKeys(
  host: SubagentRosterUiHost,
  registry: readonly { readonly provider: string; readonly id: string }[],
  config: SubagentRoleConfig,
  auth: SubagentAuthMap,
  now: number,
): string[] {
  const keys = new Set(
    host.offeredModels(registry, auth, now).map((model) => `${model.provider}/${model.id}`),
  );
  for (const key of config.customModels) {
    const step = parseSubagentModelKey(key);
    if (step?.provider !== undefined && host.providerAuthed(step.provider, auth, now))
      keys.add(key);
  }
  return [...keys].toSorted();
}

export function createAgentPicker(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (result: AgentAction | undefined) => void,
  details?: ReadonlyMap<string, LineBuilder>,
  framed = false,
): Component {
  const picker = new SearchablePicker<string>({
    items,
    maxVisibleRows: 12,
    layout: PICKER_LAYOUT,
    theme: listTheme,
    legend: false,
    emptyState: "no agents available",
    noMatches: "no matching agents",
    onSelect: (selection): void => done({ kind: "use", name: selection.value }),
    onCancel: (): void => done(undefined),
  });
  const handleKey = (data: string): void => {
    const queryEmpty = picker.getQuery() === "";
    if ((data === "b" || data === "e") && queryEmpty) {
      const selection = picker.getSelection();
      if (selection !== undefined)
        done({ kind: data === "b" ? "task" : "edit", name: selection.value });
      return;
    }
    if (data === "q" && queryEmpty) {
      done(undefined);
      return;
    }
    picker.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: picker.pointerPolicy,
    handleInput: (event): void => {
      if (event.type === "key") handleKey(event.data);
      else picker.inputLayer.handleInput(event);
    },
  };
  return {
    pointerPolicy: picker.pointerPolicy,
    inputLayer,
    render(width, context?: RenderContext): string[] {
      const lines = [...picker.render(width, context)];
      const selected = picker.getSelection();
      const build = selected === undefined ? undefined : details?.get(selected.value);
      if (build !== undefined) lines.push(...build(width));
      if (!framed) lines.push(legendLine(AGENT_PICKER_BINDINGS, width));
      return clampLines(lines, width);
    },
    handleInput: handleKey,
    invalidate(): void {
      picker.invalidate();
    },
    dispose(): void {
      picker.dispose();
    },
    cancelClaim: picker.cancelClaim,
  };
}

export function toolsToggleChrome(scope: ToolsPickScope): { title: string; hint: string[] } {
  const title = scope.editingBase
    ? `tools — ${scope.roleId} (base list)`
    : `tools — ${scope.roleId} (${scope.profile} profile)`;
  const scopeNote = scope.editingBase
    ? "saves to the base list (all profiles)"
    : `saves to the "${scope.profile}" list · base list unchanged`;
  const move = "↑↓/wheel move · space/click toggle";
  const actions =
    scope.canEditBase && !scope.editingBase ? "enter save · b edit base list" : "enter save";
  return { title, hint: [scopeNote, move, `${actions} · q/esc cancel`] };
}
export function createToolsToggle(
  options: readonly string[],
  checked: Set<string>,
  scope: ToolsPickScope,
  listTheme: SelectListTheme,
  done: (result: ToolsPickResult) => void,
): Component {
  const chrome = toolsToggleChrome(scope);
  const save = (): void =>
    done({ kind: "save", tools: options.filter((name) => checked.has(name)) });
  let selectedIndex = 0;
  const toggle = (name: string): void => {
    if (checked.has(name)) checked.delete(name);
    else checked.add(name);
  };
  const build = (): SelectList => {
    const nextList = new SelectList(
      options.map((name) => ({
        value: name,
        label: `${checked.has(name) ? "[x]" : "[ ]"} ${name}`,
      })),
      14,
      listTheme,
    );
    nextList.setSelectedIndex(selectedIndex);
    nextList.onSelectionChange = (item): void => {
      selectedIndex = options.indexOf(item.value);
    };
    nextList.onCancel = (): void => done({ kind: "cancel" });
    nextList.onSelect = (item): void => {
      toggle(item.value);
      list = build();
    };
    return nextList;
  };
  let list = build();
  return {
    pointerPolicy: "full",
    render(width, context?: RenderContext): string[] {
      const listLines = list.render(width, context?.offset(1));
      const lines = [chrome.title, ...listLines, ...chrome.hint];
      const actionRow = lines.length;
      lines.push("[ save ]");
      context?.publish({
        id: "tools-save",
        column: 0,
        row: actionRow,
        width: Math.max(1, Math.min(8, Math.floor(width))),
        height: 1,
        clickOnly: true,
        handlePointer: (intent) => {
          if (intent.kind === "activate") save();
          else if (intent.kind === "dismiss") done({ kind: "cancel" });
        },
      });
      return clampLines(lines, width);
    },
    handleInput(data): void {
      if (data === " ") {
        const item = list.getSelectedItem();
        if (item !== null) {
          toggle(item.value);
          list = build();
        }
        return;
      }
      if (getKeybindings().matches(data, "tui.select.confirm")) {
        save();
        return;
      }
      if ((data === "b" || data === "B") && scope.canEditBase && !scope.editingBase) {
        done({ kind: "editBase" });
        return;
      }
      if (data === "q") {
        done({ kind: "cancel" });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
    cancelClaim: list.cancelClaim,
  };
}
function sameTools(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && b.every((name) => new Set(a).has(name));
}
function currentToolsFor(
  tools: ToolsSpec | undefined,
  profile: string,
  editingBase: boolean,
): string[] {
  if (editingBase)
    return tools === undefined
      ? []
      : Array.isArray(tools)
        ? [...tools]
        : [...(tools["base"] ?? [])];
  return resolveTools(tools, profile) ?? [];
}

export class SubagentRosterEditor {
  private readonly host: SubagentRosterUiHost;

  constructor(host: SubagentRosterUiHost) {
    this.host = host;
  }
  async editRole(
    ctx: ExtensionContext,
    profile: string,
    roleId: SubagentRoleId,
    toolsEditor?: ToolsEditor,
  ): Promise<void> {
    for (;;) {
      const prefs = this.host.readPrefs(profile);
      const preset = prefs.presets[prefs.preset];
      if (preset === undefined) return;
      const config = preset.roles[roleId];
      if (config === undefined) return;
      const action = await pickValue(
        ctx,
        asItems([
          "change model",
          `change effort (${config.model.effort ?? "model default"})`,
          ...(toolsEditor === undefined ? [] : ["tools"]),
          "add custom model",
          ...(config.customModels.length === 0 ? [] : ["remove custom model"]),
        ]),
        undefined,
        "centered",
      );
      if (action === undefined) return;
      if (action === "tools" && toolsEditor !== undefined) {
        await this.editTools(ctx, profile, roleId, toolsEditor);
        continue;
      }
      if (action === "change model") {
        const options = offeredSubagentModelKeys(
          this.host,
          ctx.modelRegistry.getAvailable(),
          config,
          this.host.readAuth(),
          Date.now(),
        );
        if (options.length === 0) {
          ctx.ui.notify("roster: no authed providers -> log in to a provider first", "warning");
          continue;
        }
        const choice = await pickValue(ctx, asItems(options), undefined, "centered");
        if (choice !== undefined && parseSubagentModelKey(choice) !== undefined) {
          this.host.setRoleOverride(profile, roleId, (current) => ({ ...current, model: choice }));
          ctx.ui.notify(`roster: ${roleId} model -> ${choice} (profile ${profile})`, "info");
        }
        continue;
      }
      if (action.startsWith("change effort")) {
        const choice = await pickValue(
          ctx,
          asItems(["(model default)", ...this.host.effortLevels]),
          undefined,
          "centered",
        );
        if (choice === undefined) continue;
        const effort = this.host.effortLevels.find((entry) => entry === choice);
        this.host.setRoleOverride(profile, roleId, (current) =>
          choice === "(model default)"
            ? current.model === undefined
              ? {}
              : { model: current.model }
            : effort === undefined
              ? current
              : { ...current, effort },
        );
        ctx.ui.notify(`roster: ${roleId} effort -> ${choice} (profile ${profile})`, "info");
        continue;
      }
      if (action === "add custom model") {
        const form = await runForm(
          ctx,
          [{ kind: "input", key: "model", title: `Custom model for ${roleId} (provider/model)` }],
          undefined,
          "centered",
        );
        if (form.aborted) continue;
        const key = (form.values["model"] ?? "").trim();
        if (parseSubagentModelKey(key) === undefined) {
          ctx.ui.notify("roster: custom model must be provider/model", "error");
          continue;
        }
        this.host.updatePrefs(profile, (current) =>
          this.withCustom(current, roleId, (models) =>
            models.includes(key) ? models : [...models, key],
          ),
        );
        ctx.ui.notify(`roster: ${roleId} custom model + ${key}`, "info");
        continue;
      }
      if (action === "remove custom model") {
        const choice = await pickValue(ctx, asItems(config.customModels), undefined, "centered");
        if (choice !== undefined) {
          this.host.updatePrefs(profile, (current) =>
            this.withCustom(current, roleId, (models) => models.filter((key) => key !== choice)),
          );
          ctx.ui.notify(`roster: ${roleId} custom model - ${choice}`, "info");
        }
      }
    }
  }
  rosterTableText(profile: string): string {
    const prefs = this.host.readPrefs(profile);
    const preset = prefs.presets[prefs.preset];
    return preset === undefined
      ? `subagents roster (profile ${profile}) -> unavailable`
      : `subagents roster (profile ${profile} · preset ${prefs.preset} · routing ${preset.routing})\n${this.host.roleIds.map((id) => describeRole(id, preset.roles[id])).join("\n")}`;
  }
  async editRoster(ctx: ExtensionContext, profile: string): Promise<void> {
    const prefs = this.host.readPrefs(profile);
    const preset = prefs.presets[prefs.preset];
    if (preset === undefined) return;
    const top = await pickValue(
      ctx,
      asItems([
        `preset: ${prefs.preset} (switch)`,
        ...this.host.roleIds.map((id) => `${id} — ${describeSubagentStep(preset.roles[id].model)}`),
      ]),
      undefined,
      "centered",
    );
    if (top === undefined) return;
    if (top.startsWith("preset:")) {
      const choice = await pickValue(
        ctx,
        asItems(Object.keys(prefs.presets).toSorted()),
        undefined,
        "centered",
      );
      if (choice !== undefined && prefs.presets[choice] !== undefined) {
        this.host.updatePrefs(profile, (current) => ({ ...current, preset: choice }));
        ctx.ui.notify(`roster: preset -> ${choice} (profile ${profile})`, "info");
      }
      return;
    }
    const id = top.split(" — ")[0] ?? "";
    if (this.host.roleIds.includes(id as SubagentRoleId))
      await this.editRole(ctx, profile, id as SubagentRoleId);
  }
  private withCustom(
    current: SubagentRosterPreferences,
    roleId: SubagentRoleId,
    update: (models: readonly string[]) => readonly string[],
  ): SubagentRosterPreferences {
    const preset = current.presets[current.preset];
    if (preset === undefined) return current;
    const role = preset.roles[roleId];
    const roles = {
      ...preset.roles,
      [roleId]: { ...role, customModels: [...update(role.customModels)] },
    };
    return { ...current, presets: { ...current.presets, [current.preset]: { ...preset, roles } } };
  }
  private async editTools(
    ctx: ExtensionContext,
    profile: string,
    roleId: SubagentRoleId,
    editor: ToolsEditor,
  ): Promise<void> {
    const fileName = `${roleId}.md`;
    const text = editor.readRole?.(fileName);
    const spec = text === undefined ? undefined : editor.parseTools?.(text, roleId);
    if (text === undefined || spec === undefined || editor.rewriteTools === undefined) {
      ctx.ui.notify(`roster: ${fileName} could not be read -> left untouched`, "error");
      return;
    }
    // oxlint-disable-next-line typescript/unbound-method -- editor methods are closure-based; rewriteTools is invoked as editor.rewriteTools later
    const rewriteTools = editor.rewriteTools;
    // The roster's base preset is its own concept ("personal" preset), not the
    // permission-profile default: the two name spaces diverged when the
    // bundled permission stances replaced the personal/work profiles.
    const ROSTER_BASE_PRESET = "personal";
    let editingBase = false;
    const canEditBase = profile !== ROSTER_BASE_PRESET;
    for (;;) {
      const scopeProfile = editingBase ? ROSTER_BASE_PRESET : profile;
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
      if (sameTools(result.tools, current)) {
        ctx.ui.notify(
          `roster: ${roleId} tools unchanged (${editingBase ? "base list" : `profile ${scopeProfile}`})`,
          "info",
        );
        return;
      }
      if (
        !editor.writeEdited(fileName, (latest) => rewriteTools(latest, scopeProfile, result.tools))
      ) {
        ctx.ui.notify(`roster: ${fileName} could not be rewritten -> left untouched`, "error");
        return;
      }
      ctx.ui.notify(
        `roster: ${roleId} tools -> ${result.tools.length === 0 ? "(none)" : result.tools.join(", ")} (${editingBase ? "base list" : `profile ${scopeProfile}`})`,
        "info",
      );
      return;
    }
  }
}
