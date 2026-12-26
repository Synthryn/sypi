import { MODES } from "./modes.ts";
import type { FlagSpec } from "./table.ts";

export const MAINTENANCE_FLAGS: readonly FlagSpec[] = [
  {
    flag: "--config",
    detail:
      "Settings are read from the global file, the project file and the profile; --scope picks which one set writes.",
    section: "maintenance",
    summary: "Read and change settings.",
    mode: MODES["config"],
  },
  {
    flag: "--completions",
    detail: "Prints the completion script for the shell on stdout.",
    section: "maintenance",
    summary: "Print shell completions.",
    mode: MODES["completions"],
  },
  {
    flag: "--debug",
    section: "maintenance",
    summary: "Show settings and sign-in states, or write a bundle for a bug report.",
    mode: MODES["debug"],
  },
  {
    flag: "--login",
    section: "maintenance",
    summary: "Sign in to a provider.",
    mode: MODES["login"],
  },
  {
    flag: "--logout",
    section: "maintenance",
    summary: "Sign out of a provider.",
    mode: MODES["logout"],
  },
  {
    flag: "--gc",
    detail:
      "Without --apply nothing is deleted: it only lists what would go. Add --apply to delete it.",
    section: "maintenance",
    summary: "List stored files and old sessions past their keep time; clean up on request.",
    mode: MODES["gc"],
  },
  {
    flag: "--doctor",
    detail: "Without --fix nothing in the state folder is changed. Quit SyPi before --fix.",
    section: "maintenance",
    summary: "Check the stored sessions and report what is wrong.",
    mode: MODES["doctor"],
  },
  {
    flag: "--credentials",
    detail:
      "prune lists keychain credentials whose SyPi home is gone; nothing is deleted without --apply. This home's credentials are always kept.",
    section: "maintenance",
    summary: "Find and remove stored credentials of SyPi homes that no longer exist.",
    mode: MODES["credentials"],
  },
  {
    flag: "--uninstall",
    detail:
      "Without --apply nothing is deleted: it only lists what would go. The SyPi program folder is never deleted; the last line prints the command for it.",
    section: "maintenance",
    summary: "Remove everything SyPi stored on this machine.",
    mode: MODES["uninstall"],
  },
  {
    flag: "--pack",
    section: "maintenance",
    summary: "Write a session to a pack file.",
    mode: MODES["pack"],
  },
  {
    flag: "--unpack",
    section: "maintenance",
    summary: "Import a session from a pack file.",
    mode: MODES["unpack"],
  },
  {
    flag: "--import-history",
    section: "maintenance",
    summary: "Copy a session file of another tool into read-only history.",
    mode: MODES["import-history"],
  },
  {
    flag: "--models",
    section: "maintenance",
    summary: "List the models you can use.",
    mode: MODES["models"],
  },
  {
    flag: "--plugin",
    section: "maintenance",
    detail: "install takes a folder, an archive or a catalog id; running it is the approval.",
    summary: "Install, list or remove plugins: install <source>, list, remove <id>.",
    mode: MODES["plugin"],
  },
  {
    flag: "--update",
    section: "maintenance",
    detail: "Nothing is downloaded or run unless you answer yes at the prompt.",
    summary: "Look for a newer SyPi and offer the upgrade command.",
    mode: MODES["update"],
  },
];
