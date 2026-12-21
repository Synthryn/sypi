import { createHash, randomUUID } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { extractTscLib } from "./tsc-extract.ts";
import type { TscPin } from "./tsc-pins.ts";

export interface Progress {
  readonly done: number;
  readonly total: number;
}

/**
 * Fetches one pinned compiler into `folder`, leaving `<folder>/lib/tsc`, the `lib.*.d.ts` files and
 * a `version` file. The bytes go to a temporary file and are unpacked only once their size and SHA-256
 * match the pin; the unpacked files are staged in a temporary folder and renamed into place, so a
 * failure at any step leaves no partial download and no half-written compiler. Loaded only when the
 * person presses the button.
 */
export async function downloadTypescript(
  pin: TscPin,
  folder: string,
  onProgress: (progress: Progress) => void,
  options: { readonly signal?: AbortSignal; readonly fetch?: typeof fetch } = {},
): Promise<string> {
  const target = join(folder, "lib", "tsc");
  if (existsSync(target)) throw new Error(`TypeScript is already in ${folder}.`);
  mkdirSync(folder, { recursive: true });
  const partial = join(folder, `.typescript-${pin.platform}.tgz.part`);
  const stage = join(folder, `.stage-${randomUUID()}`);
  try {
    const response = await (options.fetch ?? fetch)(pin.url, {
      signal: options.signal ?? null,
    }).catch((cause: unknown) => {
      if (options.signal?.aborted) throw cause;
      throw new Error(
        `Could not reach the download server (${cause instanceof Error ? cause.message : String(cause)}).`,
      );
    });
    if (!response.ok || !response.body) throw new Error(`The server answered ${response.status}.`);
    const hash = createHash("sha256");
    let done = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        done += chunk.length;
        if (done > pin.bytes) return next(new Error("The download is larger than expected."));
        hash.update(chunk);
        onProgress({ done, total: pin.bytes });
        next(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body),
      counter,
      createWriteStream(partial, { flags: "w", mode: 0o600 }),
      options.signal ? { signal: options.signal } : {},
    );
    if (done !== pin.bytes) throw new Error("The download ended early.");
    if (hash.digest("hex") !== pin.sha256)
      throw new Error("The download does not match its checksum and was discarded.");
    await extractTscLib(partial, join(stage, "lib"));
    if (!existsSync(join(stage, "lib", "tsc")))
      throw new Error("The download has no compiler in it.");
    writeFileSync(join(stage, "version"), pin.version);
    rmSync(join(folder, "lib"), { recursive: true, force: true });
    renameSync(join(stage, "lib"), join(folder, "lib"));
    renameSync(join(stage, "version"), join(folder, "version"));
    return target;
  } finally {
    rmSync(partial, { force: true });
    rmSync(stage, { recursive: true, force: true });
  }
}
