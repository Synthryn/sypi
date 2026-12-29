/**
 * Hands an address or a file to the system's own opener. No shell is involved: `cmd /c start`
 * would read `&`, `|` and `^` in a model-written address as commands.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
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
const PREFIX = "sypi-open-";
const KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * Where files handed to an opener are written: one folder per run that only this user can enter.
 * A fixed name in the shared temporary folder could be made first by someone else.
 */
export async function openerFolder(): Promise<string> {
  // Another run's sweep may have taken an old, idle folder.
  if (folder !== undefined && existsSync(await folder)) return folder;
  folder = mkdtemp(join(tmpdir(), PREFIX));
  return folder;
}

/** Removes the folders of earlier runs that nothing was written to for a day. */
export async function sweepOpenerFolders(root = tmpdir(), now = Date.now()): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue;
    const path = join(root, entry.name);
    try {
      if (now - (await stat(path)).mtimeMs > KEPT_MS)
        await rm(path, { recursive: true, force: true });
    } catch {
      // Another user's folder in a shared temporary folder is theirs to remove.
    }
  }
}
