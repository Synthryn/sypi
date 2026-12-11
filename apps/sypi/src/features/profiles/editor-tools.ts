import type { ProfileEditorConfig } from "../../config/domains/profile-editor.ts";
import type { IconId } from "../../theme/tokens.ts";
import type { EditorPage } from "./editor-page.ts";

export type Tool = readonly [string, string, IconId, () => unknown, "destructive"?];

/** The phone's secondary actions: test id, label, icon, press. */
export const profileTools = (page: EditorPage, text: ProfileEditorConfig): readonly Tool[] => [
  ["profile-new", text.newLabel, "plus", () => page.startInput("new")],
  ["profile-copy", text.copyLabel, "copy", () => page.startInput("copy")],
  ["profile-import", text.importLabel, "open", () => page.startInput("import")],
  ["profile-export", text.exportLabel, "eye", () => page.startExport()],
  ["profile-scan", text.scanLabel, "search", () => page.startInput("scan")],
  ["profile-delete", text.deleteLabel, "trash", () => page.requestDelete(), "destructive"],
];

/** Columns a tool button spends besides its label: the icon, its space, and the side padding. */
const TOOL_CHROME = 6;

/**
 * Packs the buttons into rows of at most two, in order. Two share a row while their icons, labels and
 * padding fit in `room` columns; a button that does not fit beside the one before takes a row of its own.
 */
export function packTools<T extends readonly [string, string, ...unknown[]]>(
  tools: readonly T[],
  room: number,
): T[][] {
  const lines: T[][] = [];
  const wide = (tool: T): number => tool[1].length + TOOL_CHROME;
  for (const tool of tools) {
    const last = lines[lines.length - 1];
    const first = last?.[0];
    if (last?.length === 1 && first !== undefined && wide(first) + wide(tool) + 1 <= room)
      last.push(tool);
    else lines.push([tool]);
  }
  return lines;
}
