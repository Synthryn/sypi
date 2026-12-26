import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openerFolder, openExternal } from "../../open-external.ts";
import type { ImageData } from "./media.ts";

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
      target = join(
        await openerFolder(),
        `${Date.now()}-${image.name.replace(/[^\w.-]+/gu, "_")}.${image.mimeType.slice(6)}`,
      );
      await writeFile(target, Buffer.from(image.data, "base64"));
    }
    await openExternal(target);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
