import type { LibraryControl, LibrarySession } from "../../runtime/control.ts";

/** The control with the open session in its list: a fresh session has no saved turns, so the runtime does not list it yet. */
export function listingOpen(
  control: LibraryControl | undefined,
  open: () => LibrarySession | undefined,
): LibraryControl | undefined {
  if (control === undefined) return undefined;
  return {
    ...control,
    list: async () => {
      const listed = await control.list();
      const now = open();
      return now === undefined || listed.some((session) => session.id === now.id)
        ? listed
        : [...listed, now];
    },
  };
}
