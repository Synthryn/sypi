import { formatChord } from "../../actions/chord-text.ts";
import type { SypiConfig } from "../../config/schema.ts";

/** The `{pin}`-style names the library's hint lines may use, and the setting each one reads. */
const KEYS = {
  preview: "keyPreview",
  pin: "keyPin",
  archive: "keyArchive",
  delete: "keyDelete",
  deleteAll: "keyDeleteAll",
  rename: "keyRename",
  sort: "keySort",
  mark: "keyMark",
  markAll: "keyMarkAll",
  admissions: "keyAdmissions",
  find: "keySearch",
  scope: "keyScope",
} as const;

/** A hint line with each `{name}` as the key now set for it; a hint whose key is empty goes. */
export function keyHints(hints: string, ui: SypiConfig["library"]): string {
  return hints
    .split(/\s{2,}/u)
    .flatMap((entry) => {
      let unbound = false;
      const filled = entry.replace(/\{(\w+)\}/gu, (written, name: string) => {
        if (!Object.hasOwn(KEYS, name)) return written;
        const chord = ui[KEYS[name as keyof typeof KEYS]];
        unbound ||= chord === "";
        return formatChord(chord);
      });
      return unbound ? [] : [filled];
    })
    .join("  ");
}
