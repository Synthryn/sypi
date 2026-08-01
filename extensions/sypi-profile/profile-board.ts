/**
 * sypi-profile — active-context switcher + profile editor (the "home base").
 *
 * Bare `/profile` opens a centered board: every profile with its own stated
 * purpose (or a derived provider hint when it has none), the active one
 * preselected and marked `*`, plus a row
 * that starts a new one. Selecting a profile opens an editor whose rows drill
 * into sub-boards — extensions/skills/mcp/commands on/off, subagent preset,
 * model, effort, permissions ruleset, every profile field, and the
 * duplicate/delete/reset lifecycle — persisted to the profile JSON.
 * Switching profiles reloads so the host re-reads the gate (see
 * `applyActiveProfile`); sypi-profile itself is never gated.
 */
import type { ExtensionCommandContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { SelectItem, SelectListLayoutOptions, SelectListTheme } from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import {
  activeProfile,
  boardWithSeparator,
  boundTheme,
  type Fg,
  listProfiles,
  type MouseAwareComponent,
  mountBoard,
  padTo,
  type Profile,
  readProfile,
  readProfileReport,
  selectListHitTest,
  visibleWidth,
} from "./deps.ts";

const PICKER_MAX_VISIBLE = 10;
const PICKER_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

export function profileSummary(profile: Profile | undefined): string {
  if (profile === undefined) return "(unreadable)";
  // The profile's own stated purpose beats a derived one — it is what the
  // author wrote for this row, and it is what tells two profiles apart.
  if (profile.description !== undefined && profile.description !== "") return profile.description;
  const parts: string[] = [];
  if (profile.model !== undefined && profile.model !== "") {
    const slash = profile.model.indexOf("/");
    parts.push(slash > 0 ? profile.model.slice(0, slash) : profile.model);
  }
  return parts.length > 0 ? parts.join(" · ") : "(no details)";
}

/**
 * Why a profile did not load, named down to the field, with a count when more
 * than one thing is wrong. Advisory unknown-key notes are left out — they never
 * stop a profile loading, so they are not why this one failed.
 */
export function profileFault(name: string): string {
  const faults = readProfileReport(name).diagnostics.filter((one) => one.issue !== "unknown");
  const [first] = faults;
  if (first === undefined) return "file is missing";
  const where = first.path === "" ? "" : `"${first.path}" `;
  const more = faults.length > 1 ? ` (+${faults.length - 1} more)` : "";
  return `${where}${first.reason}${more}`;
}

export interface ProfileMenu {
  items: SelectItem[];
  /** Index of the active profile in `items`, or -1 when it is not listed. */
  activeIndex: number;
  active: string;
}

export interface ProfileMenuBuildOptions {
  readonly list?: () => string[];
  readonly read?: (name: string) => Profile | undefined;
  readonly now?: () => number;
  readonly onFirstPaint?: (elapsedMs: number) => void;
}

/**
 * Picker row that starts a new profile rather than opening one. The leading `+`
 * is what `profileNameProblem` rejects first, so no profile this command can
 * create ever carries this value.
 */
export const NEW_PROFILE_ROW = "+new";

export function buildProfileMenu(cwd?: string, options: ProfileMenuBuildOptions = {}): ProfileMenu {
  const now = options.now ?? (() => performance.now());
  const started = options.onFirstPaint === undefined ? undefined : now();
  const names = (options.list ?? listProfiles)();
  const active = activeProfile(cwd);
  const items: SelectItem[] = names.map((name) => ({
    value: name,
    label: name === active ? `${name} *` : name,
    description: profileSummary((options.read ?? readProfile)(name)),
  }));
  items.push({
    value: NEW_PROFILE_ROW,
    label: "new profile",
    description: names.length === 0 ? "start your first profile" : "start from the defaults",
  });
  if (started !== undefined) options.onFirstPaint?.(now() - started);
  return { items, activeIndex: names.indexOf(active), active };
}

/**
 * Wire a `SelectList` overlay component: active row preselected, `onSelect`
 * resolves with the chosen item's value, `onCancel` (Esc) resolves undefined.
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

/**
 * Show a SelectList anchored like native `/model` (`overlay:false` —
 * in place of the editor, not a centered floating pane) and resolve the
 * chosen value (undefined on Esc).
 */
export async function pickOverlay(
  ctx: ExtensionCommandContext,
  items: SelectItem[],
  activeIndex: number,
): Promise<string | undefined> {
  return await ctx.ui.custom<string | undefined>(
    (_tui, _theme, _keybindings, done) =>
      boardWithSeparator(createProfilePicker(items, activeIndex, getSelectListTheme(), done)),
    { overlay: false },
  );
}

/** Legend for both /profile boards — canonical `key action · … · q/esc close`. */
const PROFILE_MENU_LEGEND = "↑↓ move · click/enter open · q/esc close";
const PROFILE_EDITOR_LEGEND = "↑↓ move · click/enter edit · q/esc close";

/**
 * Wrap a picker so the pointer reaches the same rows the keys do: wheel
 * scrolls, hover moves the cursor, a tap selects. `mountBoard`'s `tapSelect`
 * only routes mouse into a component that publishes a `mouseTarget`, and row
 * geometry comes from core's `selectListHitTest` rather than a local guess.
 */
function withMouse(
  list: SelectList,
  items: readonly SelectItem[],
  activeIndex: number,
  done: (value: string | undefined) => void,
): MouseAwareComponent {
  let index = Math.max(0, activeIndex);
  list.onSelectionChange = (item): void => {
    const found = items.indexOf(item);
    if (found >= 0) index = found;
  };
  return {
    render: (width): string[] => list.render(width),
    invalidate: (): void => list.invalidate(),
    handleInput: (data): void => list.handleInput(data),
    mouseTarget: {
      hitTest: (row): number | undefined =>
        selectListHitTest(row, index, items.length, PICKER_MAX_VISIBLE),
      scrollBy: (delta): void => {
        index = Math.max(0, Math.min(index + delta, items.length - 1));
        list.setSelectedIndex(index);
      },
      hover: (at): void => {
        index = at;
        list.setSelectedIndex(at);
      },
      activate: (at): void => {
        const item = items[at];
        if (item !== undefined) done(item.value);
      },
    },
  };
}

/**
 * A centered floating board over one list: title on the frame, legend on the
 * footer, click-to-select alongside the keys. Every drill-down under `/profile`
 * mounts through this, so they share chrome, wording, and input.
 */
export async function listBoard(
  ctx: ExtensionCommandContext,
  title: string,
  items: SelectItem[],
  activeIndex = 0,
  legend: string = PROFILE_MENU_LEGEND,
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done) =>
      withMouse(
        createProfilePicker(items, activeIndex, getSelectListTheme(), done),
        items,
        activeIndex,
        done,
      ),
    { height: "centered", title, legend: () => [legend], tapSelect: true },
  );
}

/**
 * The profile PICKER as a centered floating board, framed with a title and
 * key legend. Resolves the chosen profile name (Esc -> undefined); degrades
 * to the anchored mount on a host without overlay support.
 */
export async function pickProfileBoard(
  ctx: ExtensionCommandContext,
  items: SelectItem[],
  activeIndex: number,
): Promise<string | undefined> {
  return listBoard(ctx, "settings · profiles", items, activeIndex);
}

/**
 * Logical groups for the profile editor board — its display AND keyboard-nav
 * order (the `SelectList` is rebuilt in this order so ↑↓ walks top-to-bottom).
 * A key with no matching row is skipped; any row outside every group falls into
 * a trailing "other" section, so a new editor row never silently vanishes.
 */
const EDITOR_GROUPS: ReadonlyArray<{ readonly title: string; readonly keys: readonly string[] }> = [
  { title: "modules", keys: ["extensions", "skills", "mcp", "commands"] },
  { title: "model & agents", keys: ["model", "effort", "subagentPreset"] },
  { title: "environment", keys: ["permissions", "inclean", "settings"] },
  { title: "profile", keys: ["use", "duplicate", "delete", "reset"] },
];

interface EditorSection {
  readonly title: string;
  readonly rows: SelectItem[];
}

/**
 * Reorder flat editor rows into grouped display/nav order. Matched by
 * value; anything unclaimed by a group is appended under "other" so
 * nothing is dropped.
 */
export function groupEditorRows(rows: readonly SelectItem[]): {
  ordered: SelectItem[];
  sections: EditorSection[];
} {
  const byValue = new Map(rows.map((row) => [row.value, row]));
  const claimed = new Set<string>();
  const sections: EditorSection[] = [];
  for (const group of EDITOR_GROUPS) {
    const groupRows = group.keys.flatMap((key) => {
      const row = byValue.get(key);
      if (row === undefined) return [];
      claimed.add(key);
      return [row];
    });
    if (groupRows.length > 0) sections.push({ title: group.title, rows: groupRows });
  }
  const rest = rows.filter((row) => !claimed.has(row.value));
  if (rest.length > 0) sections.push({ title: "other", rows: rest });
  return { ordered: sections.flatMap((section) => section.rows), sections };
}

/** Display name of an editor row (labels carry a trailing space for the anchored picker). */
function settingName(row: SelectItem): string {
  return row.label.trimEnd();
}

/** Selected-row cursor + its blank counterpart (arrow is glyph-gate legal). */
const CURSOR = "→ ";
const NO_CURSOR = "  ";

/**
 * The profile EDITOR as a centered board: a two-column settings grid, with
 * a `SelectList` owning nav but rendering its own grid instead of default
 * rows. Painting must go through the bound `fg` — a bare `theme.fg` crashes on `this`.
 */
export function createProfileEditorBoard(
  rows: readonly SelectItem[],
  listTheme: SelectListTheme,
  fg: Fg,
  done: (value: string | undefined) => void,
): MouseAwareComponent {
  const { ordered, sections } = groupEditorRows(rows);
  const list = new SelectList([...ordered], PICKER_MAX_VISIBLE, listTheme, PICKER_LAYOUT);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  const nameCol = Math.max(1, ...ordered.map((row) => visibleWidth(settingName(row))));
  const gap = "  ";
  // Painted line index -> row index. Section titles and spacers occupy lines
  // no row sits on, so a click maps through this rather than through the row
  // count; rebuilt every render because the grid is the only thing that knows.
  let rowAtLine: number[] = [];
  const rowIndex = (value: string | undefined): number =>
    value === undefined
      ? 0
      : Math.max(
          0,
          ordered.findIndex((row) => row.value === value),
        );
  return {
    render(_width: number): string[] {
      const focused = list.getSelectedItem()?.value;
      const lines: string[] = [];
      const map: number[] = [];
      let seen = 0;
      sections.forEach((section, index) => {
        if (index > 0) {
          lines.push("");
          map.push(-1);
        }
        lines.push(fg("dim", section.title));
        map.push(-1);
        for (const row of section.rows) {
          const selected = row.value === focused;
          const namePad = padTo(settingName(row), nameCol);
          const value = row.description ?? "";
          lines.push(
            selected
              ? fg("accent", `${CURSOR}${namePad}${gap}${value}`)
              : `${NO_CURSOR}${namePad}${gap}${fg("dim", value)}`,
          );
          map.push(seen);
          seen += 1;
        }
      });
      rowAtLine = map;
      return lines;
    },
    mouseTarget: {
      hitTest: (line): number | undefined => {
        const at = rowAtLine[line];
        return at === undefined || at < 0 ? undefined : at;
      },
      scrollBy: (delta): void => {
        const next = Math.max(
          0,
          Math.min(rowIndex(list.getSelectedItem()?.value) + delta, ordered.length - 1),
        );
        list.setSelectedIndex(next);
      },
      hover: (at): void => {
        list.setSelectedIndex(at);
      },
      activate: (at): void => {
        const row = ordered[at];
        if (row !== undefined) done(row.value);
      },
    },
    handleInput(data: string): void {
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

/**
 * Mount the profile editor board centered and resolve the chosen row key.
 * `fg` is captured inside the mount factory, where the live theme is available.
 */
export async function editorBoard(
  ctx: ExtensionCommandContext,
  name: string,
  rows: SelectItem[],
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done) =>
      createProfileEditorBoard(rows, getSelectListTheme(), boundTheme(ctx.ui.theme).fg, done),
    {
      height: "centered",
      title: `profile: ${name}`,
      legend: () => [PROFILE_EDITOR_LEGEND],
      tapSelect: true,
    },
  );
}
