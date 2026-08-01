import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { SelectItem } from "@synthryn/sypi-tui";
import { type FormStep, type Profile, readProfile, runForm, setProfileField } from "./deps.ts";
import { updateProfile } from "./editor-model.ts";
import { listBoard } from "./profile-board.ts";
import { FIELD_BOARD_LEGEND } from "./settings-board.ts";

// ── command hide / rename / alias ────────────────────────────────────

/** A command name, a rename target, and an alias are all invoked after a slash. */
const COMMAND_NAME_PATTERN = /^[a-z0-9][a-z0-9:._-]*$/i;

/** This profile's command rules, patched and written back through one seam. */
type CommandRuleBlock = NonNullable<Profile["commands"]>;

function patchCommandRules(
  name: string,
  patch: (rules: CommandRuleBlock) => CommandRuleBlock,
): void {
  updateProfile(name, (profile) => {
    const next = patch(profile.commands ?? {});
    const empty =
      (next.hidden?.length ?? 0) === 0 &&
      (next.disabled?.length ?? 0) === 0 &&
      Object.keys(next.rename ?? {}).length === 0 &&
      Object.keys(next.alias ?? {}).length === 0;
    // A rule block emptied back out is dropped, so the file never carries `{}`.
    return setProfileField(profile, "commands", empty ? undefined : next);
  });
}

/**
 * Every command the editor may act on: what the host reports plus anything the
 * profile already names. A hidden command is gone from the host's list, so
 * without the second half it could never be un-hidden from here.
 */
export function editableCommandNames(profile: Profile, registered: readonly string[]): string[] {
  const names = new Set(registered);
  for (const hidden of profile.commands?.hidden ?? []) names.add(hidden);
  for (const disabled of profile.commands?.disabled ?? []) names.add(disabled);
  for (const from of Object.keys(profile.commands?.rename ?? {})) names.add(from);
  return [...names].toSorted();
}

/** What this profile does to one command, for its board row. */
export function commandState(profile: Profile, command: string): string {
  const rules = profile.commands;
  if (rules?.hidden?.includes(command) === true) return "hidden";
  if (rules?.disabled?.includes(command) === true) return "disabled";
  const parts: string[] = [];
  const renamed = rules?.rename?.[command];
  if (renamed !== undefined) parts.push(`renamed to /${renamed}`);
  const aliases = Object.entries(rules?.alias ?? {})
    .filter(([, target]) => target === command)
    .map(([alias]) => `/${alias}`);
  if (aliases.length > 0) parts.push(`also ${aliases.join(" ")}`);
  return parts.length > 0 ? parts.join(" · ") : "on";
}

/** Prompt for a name a command answers to; undefined when cancelled or unchanged. */
async function askCommandName(
  ctx: ExtensionCommandContext,
  title: string,
  placeholder: string,
  taken: readonly string[],
): Promise<string | undefined> {
  const step: FormStep = {
    kind: "input",
    key: "name",
    title,
    placeholder,
    validate: (value) => {
      const text = value.trim();
      if (text === "") return undefined; // empty is the documented "clear it"
      if (!COMMAND_NAME_PATTERN.test(text)) return "letters, digits, colon, dot, dash, underscore";
      return taken.includes(text) ? `/${text} is already a command` : undefined;
    },
  };
  const result = await runForm(ctx, [step], getSelectListTheme(), "centered");
  return result.aborted ? undefined : (result.values["name"] ?? "").trim();
}

/** The per-command action board: hide/show, rename, alias. Returns dirty. */
async function commandActions(
  name: string,
  command: string,
  ctx: ExtensionCommandContext,
  registered: readonly string[],
): Promise<boolean> {
  const profile = readProfile(name);
  if (profile === undefined) return false;
  const hidden = profile.commands?.hidden?.includes(command) === true;
  const disabled = profile.commands?.disabled?.includes(command) === true;
  const renamed = profile.commands?.rename?.[command];
  const aliases = Object.entries(profile.commands?.alias ?? {}).filter(
    ([, target]) => target === command,
  );
  const items: SelectItem[] = [
    hidden
      ? { value: "show", label: "show", description: "list it again" }
      : { value: "hide", label: "hide", description: "drop it from the menu and the model" },
    disabled
      ? { value: "enable", label: "enable", description: "let it run again" }
      : { value: "disable", label: "disable", description: "keep it listed but refuse it" },
    {
      value: "rename",
      label: "rename",
      description: renamed === undefined ? "give it another name" : `now /${renamed}`,
    },
    { value: "alias", label: "add alias", description: "another name reaching this command" },
  ];
  if (aliases.length > 0) {
    items.push({
      value: "clear-aliases",
      label: "drop aliases",
      description: aliases.map(([alias]) => `/${alias}`).join(" "),
    });
  }
  const chosen = await listBoard(ctx, `/${command}`, items, 0, FIELD_BOARD_LEGEND);
  if (chosen === undefined) return false;
  switch (chosen) {
    case "hide":
      patchCommandRules(name, (rules) => ({
        ...rules,
        hidden: [...new Set([...(rules.hidden ?? []), command])].toSorted(),
      }));
      return true;
    case "show":
      patchCommandRules(name, (rules) => ({
        ...rules,
        hidden: (rules.hidden ?? []).filter((entry) => entry !== command),
      }));
      return true;
    case "disable":
      patchCommandRules(name, (rules) => ({
        ...rules,
        disabled: [...new Set([...(rules.disabled ?? []), command])].toSorted(),
      }));
      return true;
    case "enable":
      patchCommandRules(name, (rules) => ({
        ...rules,
        disabled: (rules.disabled ?? []).filter((entry) => entry !== command),
      }));
      return true;
    case "rename": {
      const to = await askCommandName(
        ctx,
        `rename /${command}`,
        renamed ?? "the name to invoke it by — empty restores it",
        registered.filter((entry) => entry !== command),
      );
      if (to === undefined) return false;
      patchCommandRules(name, (rules) => {
        const rename = { ...rules.rename };
        if (to === "") delete rename[command];
        else rename[command] = to;
        return { ...rules, rename };
      });
      return true;
    }
    case "alias": {
      const alias = await askCommandName(
        ctx,
        `alias for /${command}`,
        "the extra name",
        registered,
      );
      if (alias === undefined || alias === "") return false;
      patchCommandRules(name, (rules) => ({
        ...rules,
        alias: { ...rules.alias, [alias]: command },
      }));
      return true;
    }
    case "clear-aliases":
      patchCommandRules(name, (rules) => ({
        ...rules,
        alias: Object.fromEntries(
          Object.entries(rules.alias ?? {}).filter(([, target]) => target !== command),
        ),
      }));
      return true;
    default:
      return false;
  }
}

/** The commands board: every command against what this profile does to it. */
export async function commandsBoard(
  name: string,
  ctx: ExtensionCommandContext,
  registered: readonly string[],
): Promise<boolean> {
  let dirty = false;
  let index = 0;
  for (;;) {
    const profile = readProfile(name);
    if (profile === undefined) return dirty;
    const names = editableCommandNames(profile, registered);
    if (names.length === 0) {
      ctx.ui.notify("profile: no commands are registered yet — nothing to hide or rename", "info");
      return dirty;
    }
    const rows: SelectItem[] = names.map((command) => ({
      value: command,
      label: `/${command}`,
      description: commandState(profile, command),
    }));
    const chosen = await listBoard(ctx, `commands: ${name}`, rows, index);
    if (chosen === undefined) return dirty;
    index = Math.max(
      0,
      rows.findIndex((row) => row.value === chosen),
    );
    dirty = (await commandActions(name, chosen, ctx, names)) || dirty;
  }
}
