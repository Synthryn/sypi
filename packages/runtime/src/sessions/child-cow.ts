import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

/** The copy-on-write checkout tool, when it is installed. SyPi never installs it. */
export function ovnfsPath(
  pathVariable: string | undefined = process.env["PATH"],
): string | undefined {
  for (const folder of (pathVariable ?? "").split(delimiter)) {
    if (folder === "") continue;
    const candidate = join(folder, "ovnfs");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

export class CowError extends Error {}

const MAX_OUTPUT = 32 * 1024 * 1024;

/** Runs `ovnfs` with argv only (no shell); stdout is the answer, a nonzero exit is an error. */
export function ovnfs(args: readonly string[], cwd: string): Promise<string> {
  const program = ovnfsPath();
  if (program === undefined)
    return Promise.reject(new CowError("ovnfs is not installed; copy-on-write isolation needs it"));
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) child.kill();
      else out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (size > MAX_OUTPUT) reject(new CowError("the child's changes are too large to apply"));
      else if (code !== 0)
        reject(
          new CowError(
            Buffer.concat(err).toString("utf8").trim().slice(0, 1024) || `ovnfs ${args[0]} failed`,
          ),
        );
      else resolve(Buffer.concat(out).toString("utf8"));
    });
  });
}

/** Changed paths from `ovnfs diff`: one `M|A|D<TAB>path` per line. */
export const changedPaths = (listing: string): string[] =>
  listing
    .split("\n")
    .map((line) => line.split("\t")[1])
    .filter((path): path is string => path !== undefined && path !== "");
