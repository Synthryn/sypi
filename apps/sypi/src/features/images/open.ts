import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ImageData } from "./media.ts";

const run = promisify(execFile);

const OPENERS: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ["open"],
  win32: ["cmd", "/c", "start", '""'],
};

/**
 * Hands the image to the system viewer. An image that only exists as bytes (a tool result) is
 * written to a temporary file first. Over SSH this opens it on the remote machine.
 */
export async function openImage(
  image: ImageData,
  path: string | undefined,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  try {
    let target = path;
    if (target === undefined) {
      const folder = join(tmpdir(), "sypi-images");
      await mkdir(folder, { recursive: true });
      target = join(
        folder,
        `${Date.now()}-${image.name.replace(/[^\w.-]+/gu, "_")}.${image.mimeType.slice(6)}`,
      );
      await writeFile(target, Buffer.from(image.data, "base64"));
    }
    const [command = "xdg-open", ...args] = OPENERS[process.platform] ?? ["xdg-open"];
    await run(command, [...args, target]);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
