import { lstat, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { accessProblem, accessRule } from "../../protocol/src/private-access.ts";
import { LastingFailure } from "./lasting-failure.ts";

const CREDENTIAL_BYTES = 44;
/** A starting runtime may not have finished writing its credential. */
const CREDENTIAL_WAIT_MS = 2_000;
const CREDENTIAL_POLL_MS = 50;

const PREFIX = "private runtime credential";
const refused = (problem: string, cause?: unknown): LastingFailure =>
  new LastingFailure(`${PREFIX} ${problem}`, { cause });

/** The token, or why it is not there yet; anything that waiting cannot cure throws. */
async function readCredentialOnce(
  path: string,
): Promise<{ readonly token: string } | { readonly missing: string }> {
  try {
    const directory = await lstat(dirname(path));
    if (!directory.isDirectory()) throw refused("directory is not a directory");
    const folder = accessProblem(dirname(path), directory, 0o700);
    if (folder === "another-user") throw refused("directory belongs to another user");
    if (folder !== undefined) throw refused(`directory is not owner-only (${accessRule("0700")})`);
    const info = await lstat(path);
    if (!info.isFile()) throw refused("is not a regular file");
    const file = accessProblem(path, info, 0o400);
    if (file === "another-user") throw refused("belongs to another user");
    if (file === "open-to-others") throw refused("is open to other users");
    if (file === "owner-lacks-access") throw refused("is not readable by its owner");
    if (info.size < CREDENTIAL_BYTES) return { missing: "is incomplete" };
    const contents = await readFile(path, "utf8");
    if (!/^[A-Za-z0-9_-]{43}\n$/u.test(contents)) throw new Error(`${PREFIX} is malformed`);
    return { token: contents.slice(0, -1) };
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ENOENT") return { missing: "is missing" };
      const problem = `could not be read (${String(error.code)})`;
      // Another error than the access being refused, such as too many open files, can pass.
      if (error.code === "EACCES" || error.code === "EPERM") throw refused(problem, error);
      throw new Error(`${PREFIX} ${problem}`, { cause: error });
    }
    throw error;
  }
}

/** The credential in `path`, waiting a moment for one that is still being written. */
export async function readCredential(path: string, signal?: AbortSignal): Promise<string> {
  const deadline = performance.now() + CREDENTIAL_WAIT_MS;
  for (;;) {
    const read = await readCredentialOnce(path);
    if ("token" in read) return read.token;
    if (performance.now() >= deadline) throw new Error(`${PREFIX} ${read.missing}`);
    await sleep(CREDENTIAL_POLL_MS, undefined, { signal });
  }
}
