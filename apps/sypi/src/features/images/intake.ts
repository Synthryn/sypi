import { readFile, stat } from "node:fs/promises";
import type { SypiConfig } from "../../config/schema.ts";
import { createStore, type Store } from "../../state/store.ts";
import {
  absolutePath,
  describeImage,
  droppedImagePaths,
  extensionSet,
  isImagePath,
  type ImageData,
} from "./media.ts";
import { basename } from "node:path";
import { formatSize } from "../tool-cards/web-model.ts";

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

export const fill = (template: string, values: Readonly<Record<string, string | number>>): string =>
  template.replace(/\{(\w+)\}/gu, (match, key: string) => String(values[key] ?? match));

export type Loaded =
  | { readonly ok: true; readonly image: ImageAttachment }
  | { readonly ok: false; readonly reason: string };

/** What a paste turned into: the text to take out of the draft, and what to tell the person. */
export interface PasteOutcome {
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
  attachBytes(sessionId: string, name: string, bytes: Uint8Array): Loaded;
  remove(sessionId: string, id: string): void;
  clear(sessionId: string): void;
  /**
   * A paste into the composer. `undefined` when it is not a list of image paths (the caller keeps
   * it as text); otherwise resolves once the images are attached or refused.
   */
  paste(sessionId: string, workspace: string, pasted: string): Promise<PasteOutcome> | undefined;
  /** Whether `path` names an image by its extension. */
  isImage(path: string): boolean;
}

export function createImageIntake(deps: {
  readonly config: Store<SypiConfig>;
  readonly source: ImageSource;
  /** The host SyPi runs on when the terminal is another machine (SSH); `undefined` when local. */
  readonly remoteHost?: () => string | undefined;
}): ImageIntake {
  const drafts = createStore<Drafts>({});
  let counter = 0;
  const settings = () => deps.config.get().images;

  /** The checks every source of image bytes goes through, as the person-facing refusal. */
  function attachable(name: string, bytes: Uint8Array, path: string): Loaded {
    const t = settings();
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
    const read = await deps.source.read(absolute, t.maxBytes);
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
    return attachable(name, read.bytes, absolute);
  }

  const of = (sessionId: string): readonly ImageAttachment[] => drafts.get()[sessionId] ?? [];

  const add = (sessionId: string, image: ImageAttachment): void =>
    drafts.set((all) => ({ ...all, [sessionId]: [...of(sessionId), image] }));

  return {
    drafts,
    load,
    add,
    attachBytes(sessionId, name, bytes) {
      const loaded = attachable(name, bytes, "");
      if (loaded.ok) add(sessionId, loaded.image);
      return loaded;
    },
    remove: (sessionId, id) =>
      drafts.set((all) => ({ ...all, [sessionId]: of(sessionId).filter((i) => i.id !== id) })),
    clear: (sessionId) => drafts.set(({ [sessionId]: _gone, ...rest }) => rest),
    isImage: (path) => isImagePath(path, extensionSet(settings().extensions)),
    paste(sessionId, workspace, pasted) {
      const t = settings();
      if (!t.attachOnPaste) return undefined;
      const paths = droppedImagePaths(pasted, extensionSet(t.extensions));
      if (paths === undefined) return undefined;
      return (async () => {
        const failures: string[] = [];
        let attached = 0;
        for (const path of paths) {
          if (of(sessionId).length >= t.maxPerPrompt) {
            failures.push(fill(t.tooMany, { count: t.maxPerPrompt }));
            break;
          }
          const loaded = await load(path, workspace);
          if (loaded.ok) {
            add(sessionId, loaded.image);
            attached += 1;
          } else failures.push(loaded.reason);
        }
        return {
          // Only a paste that attached everything leaves the draft; a refused path stays as the text typed.
          ...(failures.length === 0 && attached > 0 ? { strip: pasted } : {}),
          ...(failures.length === 0 ? {} : { notice: failures.join(" ") }),
        };
      })();
    },
  };
}
