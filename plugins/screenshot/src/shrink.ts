import { existsSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { captureEnv, exec, findProgram } from "./capture.ts";
import type { Configuration } from "./config.ts";
import { attachNameOf, dimensions, kilobytes, sizeOf } from "./files.ts";

/** The picture Attach puts on a message. */
export interface Attachable {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly size: string;
}

/** Longest side as a share of the first try; each step is a smaller picture. */
const STEPS = [1, 0.75, 0.55, 0.4, 0.3];
const RESIZE_MS = 20_000;

type Resizer = (
  program: string,
  from: string,
  to: string,
  side: number,
  quality: number,
) => string[];
const RESIZERS: readonly (readonly [string, Resizer])[] = [
  [
    "sips",
    (program, from, to, side, quality) => [
      program,
      "-s",
      "format",
      "jpeg",
      "-s",
      "formatOptions",
      String(quality),
      "-Z",
      String(side),
      from,
      "--out",
      to,
    ],
  ],
  [
    "magick",
    (program, from, to, side, quality) => [
      program,
      from,
      "-resize",
      `${side}x${side}>`,
      "-quality",
      String(quality),
      to,
    ],
  ],
  [
    "convert",
    (program, from, to, side, quality) => [
      program,
      from,
      "-resize",
      `${side}x${side}>`,
      "-quality",
      String(quality),
      to,
    ],
  ],
];

/**
 * What Attach should use for the capture at `file`: the file itself when it is small enough for a message,
 * else a smaller JPEG beside it made with the machine's own resizer (sips, magick or convert); undefined
 * when it is too big and there is none, or no size gets under the limit.
 */
export async function attachable(
  file: string,
  size: { width: number; height: number },
  config: Configuration,
  signal?: AbortSignal,
): Promise<Attachable | undefined> {
  if (sizeOf(file) <= config.attachBytes)
    return { path: file, ...size, size: kilobytes(sizeOf(file)) };
  const env = captureEnv(config);
  const found = RESIZERS.map(([name, argv]) => [findProgram(name, config), argv] as const).find(
    ([program]) => program !== undefined,
  );
  if (found?.[0] === undefined) return undefined;
  const [program, argv] = found;
  const out = join(dirname(file), attachNameOf(basename(file)));
  const first = Math.min(config.attachMaxPixels, Math.max(size.width, size.height));
  for (const step of STEPS) {
    const side = Math.max(64, Math.round(first * step));
    const made = await exec(argv(program, file, out, side, config.attachQuality), {
      env,
      timeoutMs: RESIZE_MS,
      signal,
    });
    if (made.code !== 0 || !existsSync(out)) break;
    if (statSync(out).size <= config.attachBytes) {
      const shrunk = dimensions(out);
      return shrunk && { path: out, ...shrunk, size: kilobytes(statSync(out).size) };
    }
  }
  rmSync(out, { force: true });
  return undefined;
}
