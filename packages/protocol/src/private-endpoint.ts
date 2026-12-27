/**
 * How a runtime's endpoint is reached. POSIX: `runtime.sock` is the Unix socket. Windows: it is a
 * file in the private state folder holding the name of a named pipe, new for every runtime, so the
 * path callers pass around is the same on both.
 *
 * A pipe name is visible to every account, and once its runtime has gone anyone may listen on it.
 * So on pipes the client asks the listener to prove it holds a credential before sending one.
 */
import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

export const CHALLENGE_METHOD = "runtime.private.challenge";

export const usesNamedPipes = (platform: NodeJS.Platform = process.platform): boolean =>
  platform === "win32";

/** A local pipe only: a name from elsewhere cannot point the client at another machine. */
const PIPE_NAME = /^\\\\\.\\pipe\\sypi-[A-Za-z0-9_-]{43}$/u;

export const newPipeName = (): string =>
  `\\\\.\\pipe\\sypi-${randomBytes(32).toString("base64url")}`;

/** Whether an `lstat` of the socket path shows what a runtime puts there. */
export function isEndpointEntry(
  stat: { isFile(): boolean; isSocket(): boolean },
  platform?: NodeJS.Platform,
): boolean {
  return usesNamedPipes(platform) ? stat.isFile() : stat.isSocket();
}

/** What to connect to for a socket path; undefined when it names no pipe (yet, or any more). */
export async function endpointAddress(
  socketPath: string,
  platform?: NodeJS.Platform,
): Promise<string | undefined> {
  if (!usesNamedPipes(platform)) return socketPath;
  try {
    const record: unknown = JSON.parse(await readFile(socketPath, "utf8"));
    const pipe =
      record !== null && typeof record === "object" ? Reflect.get(record, "pipe") : undefined;
    return typeof pipe === "string" && PIPE_NAME.test(pipe) ? pipe : undefined;
  } catch {
    return undefined;
  }
}

/** Shows knowledge of `token` for this pipe and nonce without revealing it. */
export function serverProof(token: string, pipe: string, nonce: string): string {
  return createHmac("sha256", token).update(`sypi-runtime\0${pipe}\0${nonce}`).digest("base64url");
}
