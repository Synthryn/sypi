import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, readFile, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import type { SypiConfig } from "../../config/schema.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import {
  absolutePath,
  describeImage,
  extensionSet,
  isImagePath,
  jpegName,
  pastedPaths,
  quotedPath,
  shrinkSide,
  type ImageData,
  type Shrinker,
} from "./media.ts";
import { basename, join } from "node:path";
import type { SytuiPasteReceipt } from "@synthryn/sytui";
import { formatSize } from "../tool-cards/web-model.ts";
import { fill } from "../../text/template.ts";

export interface ImageAttachment extends ImageData {
  readonly id: string;
  readonly path: string;
}

type ReadResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "missing" | "unreadable" }
  | { readonly ok: false; readonly reason: "too-large"; readonly size: number };

/** Where image files come from: the machine SyPi runs on. Tests and other hosts swap it. */
export interface ImageSource {
  read(path: string, maxBytes: number): Promise<ReadResult>;
}

export const localImageSource: ImageSource = {
  async read(path, maxBytes) {
    let file: FileHandle | undefined;
    try {
      // One descriptor, checked and read: a pipe cannot hang the open, a grown file is not read.
      file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      const info = await file.stat();
      if (!info.isFile()) return { ok: false, reason: "unreadable" };
      if (info.size > maxBytes) return { ok: false, reason: "too-large", size: info.size };
      const buffer = Buffer.allocUnsafe(info.size + 1);
      let read = 0;
      while (read < buffer.length) {
        const { bytesRead } = await file.read(buffer, read, buffer.length - read, null);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      return read > info.size
        ? { ok: false, reason: "unreadable" }
        : { ok: true, bytes: buffer.subarray(0, read) };
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      return { ok: false, reason: missing ? "missing" : "unreadable" };
    } finally {
      await file?.close();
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

export const systemShrinker: Shrinker = async (bytes, side, quality) => {
  const folder = await mkdtemp(join(tmpdir(), "sypi-image-"));
  try {
    const from = join(folder, "in");
    const to = join(folder, "out.jpg");
    await writeFile(from, bytes);
    for (const [program, args] of RESIZERS) {
      try {
        // ImageMagick reads settings from the folder it runs in: never the workspace.
        await run(program, args(from, to, side, quality), { cwd: folder, timeout: 20_000 });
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
const SHRINKABLE_FILE_BYTES = 25_000_000;
/** The same for a terminal read, which moves about 0.7 MB/s and gives up after 15 s. */
const SHRINKABLE_TERMINAL_BYTES = 8 * 1024 * 1024;

/** The terminal's answer for a pasted path: the file bytes over the clipboard protocol (SyTUI `receivePaste`). */
export type ReceiveFiles = (pasted: string, maxBytes: number) => Promise<SytuiPasteReceipt>;

type Loaded =
  | { readonly ok: true; readonly image: ImageAttachment }
  | { readonly ok: false; readonly reason: string };

export interface PasteOutcome {
  /** The session the attachments went to, when the stand-in handed its drafts on while the paste loaded. */
  readonly session?: string;
  readonly strip?: string;
  /** What takes the stripped text's place: the paths of a mixed paste that are not images. */
  readonly keep?: string;
  readonly notice?: string;
}

export type Drafts<T> = Readonly<Record<string, readonly T[]>>;

/** What each session's next prompt carries, following the stand-in session to the opened one. */
export function createDrafts<T extends { readonly id: string }>() {
  const drafts = createStore<Drafts<T>>({});
  // A render still on the stand-in session keeps naming it after the drafts moved on.
  const moved = new Map<string, string>();
  const key = (sessionId: string): string => moved.get(sessionId) ?? sessionId;
  const of = (sessionId: string): readonly T[] => drafts.get()[key(sessionId)] ?? [];
  return {
    drafts,
    key,
    of,
    add: (sessionId: string, item: T): void =>
      drafts.set((all) => ({ ...all, [key(sessionId)]: [...of(sessionId), item] })),
    remove: (sessionId: string, id: string): void =>
      drafts.set((all) => ({
        ...all,
        [key(sessionId)]: of(sessionId).filter((item) => item.id !== id),
      })),
    clear: (sessionId: string): void => drafts.set(({ [key(sessionId)]: _gone, ...rest }) => rest),
    move: (from: string, to: string): void => {
      if (from === to) return;
      moved.set(from, to);
      drafts.set(({ [from]: carried = [], ...rest }) =>
        carried.length === 0 ? rest : { ...rest, [to]: [...(rest[to] ?? []), ...carried] },
      );
    },
  };
}

export function pasteOutcome(
  session: string,
  pasted: string,
  attached: number,
  failures: readonly string[],
): PasteOutcome {
  return {
    session,
    // Only a paste that attached everything leaves the draft; a refused path stays as the text typed.
    ...(failures.length === 0 && attached > 0 ? { strip: pasted } : {}),
    ...(failures.length === 0 ? {} : { notice: failures.join(" ") }),
  };
}

export interface ImageIntake {
  readonly drafts: Store<Drafts<ImageAttachment>>;
  load(path: string, workspace: string): Promise<Loaded>;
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
   * A paste into the composer. `undefined` when it names no image file (the caller keeps
   * it as text); otherwise resolves once the images are attached or refused, and the other paths
   * of the paste stay as text. Over SSH a dropped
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
  let counter = 0;
  const settings = () => deps.config.get().images;
  const readLimit = (shrinkable: number): number => {
    const t = settings();
    return t.autoResize ? Math.max(t.maxBytes, shrinkable) : t.maxBytes;
  };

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
    const read = await deps.source.read(absolute, readLimit(SHRINKABLE_FILE_BYTES));
    if (!read.ok) {
      const host = deps.remoteHost?.();
      const limit = formatSize(readLimit(SHRINKABLE_FILE_BYTES));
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

  const { drafts, key, of, add, remove, clear, move } = createDrafts<ImageAttachment>();

  return {
    drafts,
    load,
    add,
    async attachBytes(sessionId, name, bytes) {
      const loaded = await attachable(name, bytes, "");
      if (loaded.ok) add(sessionId, loaded.image);
      return loaded;
    },
    remove,
    clear,
    move,
    async pasteClipboard(sessionId, receive) {
      const t = settings();
      const limit = readLimit(SHRINKABLE_TERMINAL_BYTES);
      const receipt = await receive("", limit);
      if (!receipt.ok && receipt.code === "SYTUI_CLIPBOARD_TOO_LARGE")
        return fill(t.clipboardTooLarge, { limit: formatSize(limit) });
      if (!receipt.ok && receipt.code === "SYTUI_CLIPBOARD_DENIED") return t.clipboardRefused;
      if (!receipt.ok && receipt.code === "SYTUI_CLIPBOARD_TIMEOUT") return t.clipboardTimedOut;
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
      const extensions = extensionSet(t.extensions);
      const all = pastedPaths(pasted);
      const paths = all.filter((path) => isImagePath(path, extensions));
      if (paths.length === 0) return undefined;
      const others = all.filter((path) => !isImagePath(path, extensions));
      // The terminal is asked about the images only.
      const asked = others.length === 0 ? pasted : paths.map(quotedPath).join(" ");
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
          const limit = readLimit(SHRINKABLE_TERMINAL_BYTES);
          const receipt = await receive(asked, limit);
          const files = receipt.ok ? receipt.files : [];
          if (!receipt.ok && receipt.code === "SYTUI_CLIPBOARD_TOO_LARGE")
            failures.push(fill(t.clipboardTooLarge, { limit: formatSize(limit) }));
          else if (files.length === 0) failures.push(...paths.map(refused));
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
        const outcome = pasteOutcome(key(sessionId), pasted, attached, failures);
        return outcome.strip === undefined || others.length === 0
          ? outcome
          : { ...outcome, keep: others.map(quotedPath).join(" ") };
      })();
    },
  };
}
