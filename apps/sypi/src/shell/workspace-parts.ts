import { homedir } from "node:os";
import { basename } from "node:path";

/** The workspace folder as the sidebar footer names it: its name, and its path with the home folder as `~`. */
export function workspaceParts(workspace: string | undefined): {
  readonly name: string;
  readonly path: string;
} {
  if (workspace === undefined || workspace.trim() === "") {
    return { name: "Workspace", path: "" };
  }
  const trimmed = workspace.replace(/\/+$/u, "") || "/";
  const home = homedir();
  const path =
    trimmed === home
      ? "~"
      : trimmed.startsWith(`${home}/`)
        ? `~${trimmed.slice(home.length)}`
        : trimmed;
  return { name: basename(trimmed) || trimmed, path };
}
