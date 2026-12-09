import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import type { SypiConfig } from "../../config/schema.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import {
  absolutePath,
  describeImage,
  droppedImagePaths,
  extensionSet,
  isImagePath,
  jpegName,
  shrinkSide,
  type ImageData,
  type Shrinker,
} from "./media.ts";
import { basename, join } from "node:path";
import type { SytuiPasteReceipt } from "sytui";
import { formatSize } from "../tool-cards/web-model.ts";
import { fill } from "../../text/template.ts";

/** An image waiting to go with the next prompt of a session. */
export interface ImageAttachment extends ImageData {
  readonly id: string;
  /** Where it was read from. */
  readonly path: string;
}

export type ReadResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "missing" | "unreadable" }
  | { readonly ok: false; readonly reason: "too-large"; readonly size: number };

/** Where image files come from: the machine SyPi runs on. Tests and other hosts swap it. */
export interface ImageSource {
  read(path: string, maxBytes: number): Promise<ReadResult>;
}

export const localImageSource: ImageSource = {
  async read(path, maxBytes) {
    try {
      const info = await stat(path);
      if (!info.isFile()) return { ok: false, reason: "unreadable" };
      if (info.size > maxBytes) return { ok: false, reason: "too-large", size: info.size };
      return { ok: true, bytes: await readFile(path) };
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      return { ok: false, reason: missing ? "missing" : "unreadable" };
    }
  },
};

const run = promisify(execFile);
const RESIZERS: readonly (readonly [
  string,
  (from: string, to: string, side: number, quality: number) => string[],
])[] = [
  [
    "sips",
    (from, to, side, quality) => [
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
    (from, to, side, quality) => [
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
    (from, to, side, quality) => [
      from,
      "-resize",
      `${side}x${side}>`,
      "-quality",
      String(quality),
      to,
    ],
  ],
];

/** The machine's own image program (sips, magick or convert), run on temporary files. */
export const systemShrinker: Shrinker = async (bytes, side, quality) => {
  const folder = await mkdtemp(join(tmpdir(), "sypi-image-"));
  try {
    const from = join(folder, "in");
    const to = join(folder, "out.jpg");
    await writeFile(from, bytes);
    for (const [program, args] of RESIZERS) {
      try {
        await run(program, args(from, to, side, quality), { timeout: 20_000 });
        return await readFile(to);
      } catch {
        // Not installed, or it could not read the image: try the next program.
      }
    }
    return undefined;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

/** Largest file read when shrinking is on: the shrunk copy, not the original, has to fit `maxBytes`. */
const SHRINKABLE_READ_BYTES = 25_000_000;

/** The terminal's answer for a pasted path: the file bytes over the clipboard protocol (SyTUI `receivePaste`). */
export type ReceiveFiles = (pasted: string, maxBytes: number) => Promise<SytuiPasteReceipt>;

export type Loaded =
  | { readonly ok: true; readonly image: ImageAttachment }
  | { readonly ok: false; readonly reason: string };

/** What a paste turned into: the text to take out of the draft, and what to tell the person. */
export interface PasteOutcome {
  /** The session the attachments went to, when the stand-in handed its drafts on while the paste loaded. */
  readonly session?: string;
  readonly strip?: string;
  readonly notice?: string;
}

type Drafts = Readonly<Record<string, readonly ImageAttachment[]>>;

export interface ImageIntake {
  /** Images attached to each session's next prompt. */
  readonly drafts: Store<Drafts>;
  /** Reads an image file for `workspace` and describes it, or says why not. */
  load(path: string, workspace: string): Promise<Loaded>;
  /** Attaches `image` to the session's next prompt. */
  add(sessionId: string, image: ImageAttachment): void;
  /**
   * Attaches an image that arrived as bytes rather than as a path (a terminal upload, a clipboard
   * read): the same checks and limits as a file. `name` is what the chip shows.
   */
  attachBytes(sessionId: string, name: string, bytes: Uint8Array): Promise<Loaded>;
  remove(sessionId: string, id: string): void;
  clear(sessionId: string): void;
  /**
   * Hands the drafts of `from` to `to`, including pastes still loading for `from`: the stand-in
   * session of a runtime that is still starting gives its drafts to the one the runtime opens.
   */
  move(from: string, to: string): void;
  /**
   * A paste into the composer. `undefined` when it is not a list of image paths (the caller keeps
   * it as text); otherwise resolves once the images are attached or refused. Over SSH a dropped
   * path names a file on the terminal's machine: `receive` asks the terminal for its bytes.
   */
  paste(
    sessionId: string,
    workspace: string,
    pasted: string,
    receive?: ReceiveFiles,
  ): Promise<PasteOutcome> | undefined;
  /** Attaches the images on the system clipboard (`receive("")` asks the terminal); resolves with what to tell the person, if anything. */
  pasteClipboard(sessionId: string, receive: ReceiveFiles): Promise<string | undefined>;
  /** Whether `path` names an image by its extension. */
  isImage(path: string): boolean;
}

export function createImageIntake(deps: {
  readonly config: Store<SypiConfig>;
  readonly source: ImageSource;
  /** Shrinks images when `images.autoResize` is on; defaults to the machine's own image program. */
  readonly shrink?: Shrinker;
  /** The host SyPi runs on when the terminal is another machine (SSH); `undefined` when local. */
  readonly remoteHost?: () => string | undefined;
}): ImageIntake {
  const drafts = createStore<Drafts>({});
  let counter = 0;
  const settings = () => deps.config.get().images;

  /** The checks every source of image bytes goes through, as the person-facing refusal. */
  async function attachable(name: string, bytes: Uint8Array, path: string): Promise<Loaded> {
    const t = settings();
    if (t.autoResize) {
      const side = shrinkSide(bytes, t.resizeMaxDimension, t.maxBytes);
      const small =
        side === undefined
          ? undefined
          : await (deps.shrink ?? systemShrinker)(bytes, side, t.resizeQuality);
      if (small !== undefined && small.length < bytes.length) {
        name = jpegName(name);
        bytes = small;
      }
    }
    const described = describeImage(name, bytes, t.maxBytes);
    if (!described.ok) {
      const reason =
        described.reason === "too-large"
          ? fill(t.tooLarge, {
              name,
              size: formatSize(bytes.length),
              limit: formatSize(t.maxBytes),
            })
          : fill(t.unsupported, { name });
      return { ok: false, reason };
    }
    counter += 1;
    return { ok: true, image: { ...described.image, id: `image-${counter}`, path } };
  }

  async function load(path: string, workspace: string): Promise<Loaded> {
    const t = settings();
    const absolute = absolutePath(path, workspace);
    const name = basename(absolute);
    const read = await deps.source.read(
      absolute,
      t.autoResize ? Math.max(t.maxBytes, SHRINKABLE_READ_BYTES) : t.maxBytes,
    );
    if (!read.ok) {
      const host = deps.remoteHost?.();
      const limit = formatSize(t.maxBytes);
      const message =
        read.reason === "missing"
          ? host === undefined
            ? fill(t.notFound, { path })
            : fill(t.remoteMissing, { path, host })
          : read.reason === "too-large"
            ? fill(t.tooLarge, { name, size: formatSize(read.size), limit })
            : fill(t.unsupported, { name });
      return { ok: false, reason: message };
    }
    return await attachable(name, read.bytes, absolute);
  }

  const moved = new Map<string, string>();
  const key = (sessionId: string): string => moved.get(sessionId) ?? sessionId;
  const of = (sessionId: string): readonly ImageAttachment[] => drafts.get()[key(sessionId)] ?? [];

  const add = (sessionId: string, image: ImageAttachment): void =>
    drafts.set((all) => ({ ...all, [key(sessionId)]: [...of(sessionId), image] }));

  return {
    drafts,
    load,
    add,
    async attachBytes(sessionId, name, bytes) {
      const loaded = await attachable(name, bytes, "");
      if (loaded.ok) add(sessionId, loaded.image);
      return loaded;
    },
    remove: (sessionId, id) =>
      drafts.set((all) => ({
        ...all,
        [key(sessionId)]: of(sessionId).filter((i) => i.id !== id),
      })),
    clear: (sessionId) => drafts.set(({ [key(sessionId)]: _gone, ...rest }) => rest),
    move(from, to) {
      if (from === to) return;
      moved.set(from, to);
      drafts.set(({ [from]: carried = [], ...rest }) =>
        carried.length === 0 ? rest : { ...rest, [to]: [...(rest[to] ?? []), ...carried] },
      );
    },
    async pasteClipboard(sessionId, receive) {
      const t = settings();
      const receipt = await receive("", t.maxBytes);
      const files = receipt.ok ? receipt.files.filter((file) => file.kind === "bytes") : [];
      if (files.length === 0) return t.clipboardEmpty;
      const failures: string[] = [];
      for (const [at, file] of files.entries()) {
        if (of(sessionId).length >= t.maxPerPrompt) {
          failures.push(fill(t.tooMany, { count: t.maxPerPrompt }));
          break;
        }
        const ext = file.mime.split("/")[1] ?? "png";
        const loaded = await this.attachBytes(sessionId, `clipboard-${at + 1}.${ext}`, file.bytes);
        if (!loaded.ok) failures.push(loaded.reason);
      }
      return failures.length === 0 ? undefined : failures.join(" ");
    },
    isImage: (path) => isImagePath(path, extensionSet(settings().extensions)),
    paste(sessionId, workspace, pasted, receive) {
      const t = settings();
      if (!t.attachOnPaste) return undefined;
      const paths = droppedImagePaths(pasted, extensionSet(t.extensions));
      if (paths === undefined) return undefined;
      return (async () => {
        const failures: string[] = [];
        let attached = 0;
        const host = deps.remoteHost?.();
        const full = (): boolean => {
          if (of(sessionId).length < t.maxPerPrompt) return false;
          failures.push(fill(t.tooMany, { count: t.maxPerPrompt }));
          return true;
        };
        const take = (loaded: Loaded): void => {
          if (loaded.ok) {
            add(sessionId, loaded.image);
            attached += 1;
          } else failures.push(loaded.reason);
        };
        const refused = (path: string): string => fill(t.remoteMissing, { path, host: host ?? "" });
        if (host !== undefined && receive !== undefined) {
          const receipt = await receive(pasted, t.maxBytes);
          const files = receipt.ok ? receipt.files : [];
          if (files.length === 0) failures.push(...paths.map(refused));
          for (const [at, file] of files.entries()) {
            if (full()) break;
            const path = paths.length === files.length ? paths[at] : undefined;
            if (file.kind === "bytes") {
              const ext = file.mime.split("/")[1] ?? "png";
              const name = path === undefined ? `pasted-${at + 1}.${ext}` : basename(path);
              take(await attachable(name, file.bytes, ""));
            } else if (file.local) take(await load(file.path, workspace));
            else failures.push(refused(file.path));
          }
        } else {
          for (const path of paths) {
            if (full()) break;
            take(await load(path, workspace));
          }
        }
        return {
          session: key(sessionId),
          // Only a paste that attached everything leaves the draft; a refused path stays as the text typed.
          ...(failures.length === 0 && attached > 0 ? { strip: pasted } : {}),
          ...(failures.length === 0 ? {} : { notice: failures.join(" ") }),
        };
      })();
    },
  };
}
