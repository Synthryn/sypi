import { existsSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { captureEnv, exec, findProgram } from "./capture.ts";
import type { Configuration } from "./config.ts";
import { attachNameOf, dimensions, kilobytes, modelNameOf, sizeOf } from "./files.ts";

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

/** A copy of the picture at `file` no bigger than `limit`: the file itself when it fits, else a smaller JPEG at `out`. */
async function smaller(
  file: string,
  size: { width: number; height: number },
  config: Configuration,
  copy: { limit: number; maxPixels: number; quality: number; out: string },
  signal?: AbortSignal,
): Promise<Attachable | undefined> {
  if (sizeOf(file) <= copy.limit) return { path: file, ...size, size: kilobytes(sizeOf(file)) };
  const env = captureEnv(config);
  const found = RESIZERS.map(([name, argv]) => [findProgram(name, config), argv] as const).find(
    ([program]) => program !== undefined,
  );
  if (found?.[0] === undefined) return undefined;
  const [program, argv] = found;
  const first = Math.min(copy.maxPixels, Math.max(size.width, size.height));
  for (const step of STEPS) {
    const side = Math.max(64, Math.round(first * step));
    const made = await exec(argv(program, file, copy.out, side, copy.quality), {
      env,
      timeoutMs: RESIZE_MS,
      signal,
    });
    if (made.code !== 0 || !existsSync(copy.out)) break;
    if (statSync(copy.out).size <= copy.limit) {
      const shrunk = dimensions(copy.out);
      return shrunk && { path: copy.out, ...shrunk, size: kilobytes(statSync(copy.out).size) };
    }
  }
  rmSync(copy.out, { force: true });
  return undefined;
}

/**
 * What Attach should use for the capture at `file`: the file itself when it is small enough for a message,
 * else a smaller JPEG beside it made with the machine's own resizer (sips, magick or convert); undefined
 * when it is too big and there is none, or no size gets under the limit.
 */
export const attachable = (
  file: string,
  size: { width: number; height: number },
  config: Configuration,
  signal?: AbortSignal,
): Promise<Attachable | undefined> =>
  smaller(
    file,
    size,
    config,
    {
      limit: config.attachBytes,
      maxPixels: config.attachMaxPixels,
      quality: config.attachQuality,
      out: join(dirname(file), attachNameOf(basename(file))),
    },
    signal,
  );

/** The picture a model call returns: under `modelImageBytes`, so it fits in one reply to the host. */
export const forModel = (
  file: string,
  size: { width: number; height: number },
  config: Configuration,
  signal?: AbortSignal,
): Promise<Attachable | undefined> =>
  smaller(
    file,
    size,
    config,
    {
      limit: config.modelImageBytes,
      maxPixels: config.modelMaxPixels,
      quality: config.attachQuality,
      out: join(dirname(file), modelNameOf(basename(file))),
    },
    signal,
  );
