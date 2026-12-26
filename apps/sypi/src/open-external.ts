/**
 * Hands an address or a file to the system's own opener. No shell is involved: `cmd /c start`
 * would read `&`, `|` and `^` in a model-written address as commands.
 */
import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The argv that opens `target`; exported for the platform test. */
export function openerCommand(
  target: string,
  platform: NodeJS.Platform = process.platform,
): readonly [string, readonly string[]] {
  if (platform === "darwin") return ["open", [target]];
  if (platform !== "win32") return ["xdg-open", [target]];
  // By full path: Windows looks in the current folder first for a bare name.
  const system = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32");
  return [join(system, "rundll32.exe"), ["url.dll,FileProtocolHandler", target]];
}

export async function openExternal(target: string): Promise<void> {
  const [file, args] = openerCommand(target);
  // Outside the workspace: the opener and whatever it starts take nothing from the repository.
  await run(file, [...args], { cwd: homedir() });
}

let folder: Promise<string> | undefined;

/**
 * Where files handed to an opener are written: one folder per run that only this user can enter.
 * A fixed name in the shared temporary folder could be made first by someone else.
 */
export const openerFolder = (): Promise<string> =>
  (folder ??= mkdtemp(join(tmpdir(), "sypi-open-")));
