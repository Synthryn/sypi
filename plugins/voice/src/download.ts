import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { PinnedModel } from "./whisper-models.ts";

export interface Progress {
  readonly done: number;
  readonly total: number;
}

/**
 * Fetches one pinned model into `folder`. The bytes go to a temporary file beside the final one
 * and are renamed into place only once their size and SHA-256 match the pin; on any failure the
 * partial file is removed and the error says why. Loaded only when the person presses the button.
 */
export async function downloadModel(
  model: PinnedModel,
  folder: string,
  onProgress: (progress: Progress) => void,
  signal?: AbortSignal,
): Promise<string> {
  const target = join(folder, model.file);
  if (existsSync(target)) throw new Error(`${model.file} is already in ${folder}.`);
  mkdirSync(folder, { recursive: true });
  const partial = join(folder, `.${model.file}.part`);
  try {
    const response = await fetch(model.url, { signal: signal ?? null });
    if (!response.ok || !response.body) throw new Error(`The server answered ${response.status}.`);
    const hash = createHash("sha256");
    const out = createWriteStream(partial, { flags: "w", mode: 0o600 });
    let done = 0;
    try {
      for await (const chunk of response.body) {
        done += chunk.byteLength;
        if (done > model.bytes) throw new Error("The download is larger than expected.");
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((resolve) => out.once("drain", resolve));
        onProgress({ done, total: model.bytes });
      }
    } finally {
      await new Promise((resolve) => out.end(resolve));
    }
    if (done !== model.bytes) throw new Error("The download ended early.");
    if (hash.digest("hex") !== model.sha256)
      throw new Error("The download does not match its checksum and was discarded.");
    renameSync(partial, target);
    return target;
  } catch (cause) {
    rmSync(partial, { force: true });
    throw cause;
  }
}
