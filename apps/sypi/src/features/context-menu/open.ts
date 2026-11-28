import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

const run = promisify(execFile);

const OPENERS: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ["open"],
  win32: ["cmd", "/c", "start", '""'],
};

/** Hands an http(s) address to the system browser. Over SSH this opens it on the remote machine. */
export async function openLink(url: string): Promise<void> {
  if (!/^https?:\/\//iu.test(url)) throw new Error("only http and https links are opened");
  const [command = "xdg-open", ...args] = OPENERS[process.platform] ?? ["xdg-open"];
  await run(command, [...args, url]);
}

/** Writes a code block under the temporary folder, named after its content, and returns the file. */
export async function scratchFile(code: string, extension: string): Promise<string> {
  const folder = join(tmpdir(), "sypi-code");
  await mkdir(folder, { recursive: true });
  const name = createHash("sha256").update(code).digest("hex").slice(0, 12);
  const file = join(folder, `${name}.${extension}`);
  await writeFile(file, code.endsWith("\n") ? code : `${code}\n`, "utf8");
  return file;
}
