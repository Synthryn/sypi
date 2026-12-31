import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeSession } from "../../runtime/connect-shared.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { fill } from "../../text/template.ts";
import { resolveDirectory } from "./directory.ts";
import { resumeRequested } from "./resume-last.ts";

/** Adds the directories `--add-dir` names to the workspace, as `/add-dir` does; each refusal is reported. */
export async function addLaunchDirectories(
  control: Pick<RuntimeControl, "directories">,
  directories: readonly string[],
  workspace: string,
  report: (problem: string) => void,
): Promise<void> {
  for (const input of directories) {
    const found = resolveDirectory(input, workspace);
    if (!found.ok) {
      report(`--add-dir: ${found.reason}`);
      continue;
    }
    const added = await control.directories?.add(found.path);
    if (added === undefined) return report("--add-dir: this runtime holds no extra directories");
    if (!added.ok) report(`--add-dir: ${added.reason}`);
  }
}

/** `--fork <id>`: the session opened, then forked from its last finished reply; the forked session's id. */
export async function forkRequested(
  opened: Pick<RuntimeSession, "control" | "sessionId">,
  where: { readonly home: string; readonly workspace: string },
  id: string,
  fork: SypiConfig["fork"],
  report: (problem: string) => void,
): Promise<string | undefined> {
  const switched = await resumeRequested(opened, where, { kind: "id", id }, report);
  if (switched !== id) return undefined;
  const title = (await opened.control.library?.list())?.find((s) => s.id === id)?.title ?? "";
  const forked = await opened.control.fork?.fork({
    name: fill(fork.nameTemplate, { title }),
    excerptChars: fork.excerptChars,
  });
  if (forked?.ok === true) return forked.sessionId;
  report(`--fork: ${forked === undefined ? "this runtime cannot fork" : forked.reason}`);
  return undefined;
}
