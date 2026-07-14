/**
 * jardopi-profile — active-context switcher (PLAN Part 5, extension #1).
 *
 * Bare `/profile` opens a navigable picker overlay (like `/model`): every
 * profile with a one-line theme/provider hint, the active one preselected and
 * marked `*`; selecting switches, Esc cancels. `/profile <name>` stays as a
 * fast-path (with argument completions). Switching writes `jardopi/state.json`
 * via core `setActiveProfile`; other extensions self-read the active profile
 * and react on their own (statusline re-applies theme, effort re-applies
 * level), so nothing here needs to poke them. Thin by design (P3).
 */
import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type {
  AutocompleteItem,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import type { Profile } from "../../core/index.ts";
import {
  activeProfile,
  DEFAULT_PROFILE,
  listProfiles,
  profilePath,
  readProfile,
  readState,
  setActiveProfile,
  writeProfile,
  writeState,
} from "../../core/index.ts";

const PICKER_MAX_VISIBLE = 10;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

/** One-line hint for a profile row: theme + provider drawn from the JSON. */
export function profileSummary(profile: Profile | undefined): string {
  if (profile === undefined) return "(unreadable)";
  const parts: string[] = [];
  if (profile.theme !== undefined && profile.theme !== "") parts.push(`theme:${profile.theme}`);
  if (profile.model !== undefined && profile.model !== "") {
    const slash = profile.model.indexOf("/");
    parts.push(slash > 0 ? profile.model.slice(0, slash) : profile.model);
  }
  return parts.length > 0 ? parts.join(" · ") : "(no details)";
}

export interface ProfileMenu {
  items: SelectItem[];
  /** Index of the active profile in `items`, or -1 when it is not listed. */
  activeIndex: number;
  active: string;
}

/** Build the picker rows: value = name, label marks the active one with `*`. */
export function buildProfileMenu(cwd?: string): ProfileMenu {
  const names = listProfiles();
  const active = activeProfile(cwd);
  const items: SelectItem[] = names.map((name) => ({
    value: name,
    label: name === active ? `${name} *` : name,
    description: profileSummary(readProfile(name)),
  }));
  return { items, activeIndex: names.indexOf(active), active };
}

/**
 * Wire a `SelectList` overlay component: active row preselected, `onSelect`
 * resolves with the chosen profile name, `onCancel` (Esc) resolves undefined.
 * `listTheme` is injected so tests can drive it without an initialized theme.
 */
export function createProfilePicker(
  items: SelectItem[],
  activeIndex: number,
  listTheme: SelectListTheme,
  done: (value: string | undefined) => void,
): SelectList {
  const list = new SelectList(items, PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  if (activeIndex >= 0) list.setSelectedIndex(activeIndex);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return list;
}

/** Switch the active profile via core, notifying success or the failure. */
function switchProfile(name: string, ctx: ExtensionCommandContext): void {
  try {
    setActiveProfile(name);
  } catch (error) {
    ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
    return;
  }
  ctx.ui.notify(`profile: ${name}`, "info");
}

/**
 * First-run profiles, seeded on session start (T-081 self-seeding; formerly the
 * `jardopi install` CLI wrote these). Each is minimal — every field falls back
 * to a default when absent — so a maximal profile stays a deliberate edit.
 */
const SEED_PROFILES: Record<string, Omit<Profile, "name">> = {
  personal: { permissions: "default" },
  work: { permissions: "default" },
};

/**
 * Write the seed profiles + active-profile state on first run. Idempotent and
 * never destructive: an existing profile file or state.json is left untouched,
 * so a user's edits always win. L3 — writes only under `~/.pi/agent/jardopi/`.
 */
export function seedProfiles(): void {
  for (const [name, body] of Object.entries(SEED_PROFILES)) {
    if (existsSync(profilePath(name))) continue;
    writeProfile({ name, ...body });
  }
  // Set the active profile only when unset — ordering-independent (another
  // extension may create state.json first), and never clobbers a user's switch.
  if (readState().activeProfile === undefined) writeState({ activeProfile: DEFAULT_PROFILE });
}

export default function (pi: ExtensionAPI): void {
  pi.on("session_start", async () => {
    seedProfiles();
  });

  pi.registerCommand("profile", {
    description: "Switch profile: /profile opens a picker, /profile <name> is a fast-path",
    getArgumentCompletions: (prefix): AutocompleteItem[] | null => {
      const names = listProfiles().filter((name) => name.startsWith(prefix));
      if (names.length === 0) return null;
      return names.map((name) => ({
        value: name,
        label: name,
        description: profileSummary(readProfile(name)),
      }));
    },
    handler: async (args, ctx): Promise<void> => {
      const name = args.trim();
      if (name !== "") {
        switchProfile(name, ctx);
        return;
      }
      const menu = buildProfileMenu(ctx.cwd);
      if (menu.items.length === 0) {
        ctx.ui.notify("no profiles found", "warning");
        return;
      }
      const chosen = await ctx.ui.custom<string | undefined>(
        (_tui, _theme, _keybindings, done) =>
          createProfilePicker(menu.items, menu.activeIndex, getSelectListTheme(), done),
        { overlay: true },
      );
      if (chosen !== undefined && chosen !== "") switchProfile(chosen, ctx);
    },
  });
}
