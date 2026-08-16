import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { padVisible } from "./profile-inspector.ts";

export type SettingsFocus = "categories" | "settings";

export function settingsPaneLine(line: string, width: number, focused: boolean): string {
  const safeWidth = Math.max(1, Math.floor(width));
  const clipped = truncateToWidth(line, safeWidth, "…");
  return padVisible(focused ? clipped : faintPaneLine(clipped), safeWidth);
}

/**
 * Recede one pane line with SGR faint. Wrapping the already-colored line
 * keeps every inner color (including the unthemed rows and the search box)
 * visible but washed out, so the focused pane's accent rows are the only
 * bright element. Blank lines stay untouched to avoid stray escapes.
 */
function faintPaneLine(line: string): string {
  if (line === "") return line;
  const rearmed = line
    .replaceAll("\x1b[0m", "\x1b[0m\x1b[2m")
    .replaceAll("\x1b[22m", "\x1b[22m\x1b[2m");
  return `\x1b[2m${rearmed}\x1b[22m`;
}

export interface SettingsFooterOptions {
  readonly width: number;
  readonly focus: SettingsFocus;
  readonly activeCategory: string;
  readonly hasProfileWorkspace: boolean;
  readonly submenuOpen: boolean;
  readonly contentOwnsFooter?: boolean;
}

export function settingsFooterLines(options: SettingsFooterOptions): string[] {
  return footerLines(options.width, footerActions(options));
}

export function settingsSearchFooterLines(width: number): string[] {
  return footerLines(width, ["↑↓ move", "enter/click jump", "type to search", "esc close"]);
}

function footerLines(width: number, actions: readonly string[]): string[] {
  const safeWidth = Math.max(1, Math.floor(width));
  const lines: string[] = [];
  for (const action of actions) {
    const shown = truncateToWidth(action, safeWidth, "…");
    const previous = lines[lines.length - 1];
    if (previous !== undefined && visibleWidth(previous) + 2 + visibleWidth(shown) <= safeWidth) {
      lines[lines.length - 1] = `${previous}  ${shown}`;
    } else {
      lines.push(shown);
    }
  }
  return lines.map((line) => theme.fg("dim", line));
}

function footerActions(options: SettingsFooterOptions): readonly string[] {
  if (options.contentOwnsFooter === true) return ["esc back"];
  if (options.focus === "categories") {
    return ["↑↓/wheel move", "enter/click/→ open", "/ search all", "tab switch", "esc close"];
  }
  if (options.activeCategory === "profiles" && options.hasProfileWorkspace) {
    return [
      "↑↓/wheel preview",
      "enter/click use",
      "e edit",
      "n new",
      "d duplicate",
      "r rename",
      "x delete",
      "g global default",
      "/ search",
      "tab/click actions",
      "esc back",
    ];
  }
  if (options.submenuOpen) return ["↑↓/wheel move", "enter/click change", "esc back"];
  return [
    "↑↓/wheel move",
    "enter/click change",
    "type to search",
    "/ search all",
    "tab/← categories",
    "esc back",
  ];
}

/** Viewport height of a fullscreen settings surface; unknown terminals fall back. */
export function settingsViewportRows(): number {
  const rows = process.stdout.rows;
  if (typeof rows === "number" && Number.isFinite(rows) && rows > 0)
    return Math.max(8, Math.floor(rows));
  return 40;
}
