import type { SypiConfig } from "../../config/schema.ts";
import type { FileRef, ImagePart, RuntimeControl } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import { splitImageMentions } from "../images/control.ts";
import type { ImageIntake } from "../images/intake.ts";
import type { ComposerSources } from "./sources.ts";

export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Trailing sentence punctuation that is not part of an unquoted path. */
const TRAILING = /[.,;:!?)\]}'"]+$/u;

/** `path`, `path:12` or `path:12-20`; the path itself may contain a colon, so the exact name is tried first. */
function withRange(token: string, isFile: (path: string) => boolean): FileRef | undefined {
  if (isFile(token)) return { path: token };
  const ranged = /^(.+):(\d+)(?:-(\d+))?$/u.exec(token);
  if (ranged === null) return undefined;
  const [, path = "", first = "", last] = ranged;
  const from = Number(first);
  const to = last === undefined ? undefined : Number(last);
  if (!isFile(path) || from < 1 || (to !== undefined && to < from)) return undefined;
  return { path, from, ...(to === undefined ? {} : { to }) };
}

/**
 * The files a prompt mentions: words that start with `prefix` and name a file `isFile` knows, with
 * an optional `:from-to` line range, bare or in quotes (`@"my file.ts":3-9`). Anything else that
 * starts with the prefix (a person's name, a folder) stays ordinary text. Skills (`$name`) are not
 * attached here: the runtime selects skills per profile, not per prompt.
 */
export function parseMentions(
  text: string,
  prefix: string,
  isFile: (path: string) => boolean,
): FileRef[] {
  const pattern = new RegExp(
    `(?<=^|\\s)${escapeRegExp(prefix)}(?:"([^"]+)"(?::(\\d+)(?:-(\\d+))?)?|(\\S+))`,
    "gu",
  );
  const refs: FileRef[] = [];
  for (const match of text.matchAll(pattern)) {
    const [, quoted, quotedFrom, quotedTo, bare] = match;
    let ref: FileRef | undefined;
    if (quoted !== undefined) {
      const range =
        quotedFrom === undefined
          ? ""
          : `:${quotedFrom}${quotedTo === undefined ? "" : `-${quotedTo}`}`;
      ref = withRange(`${quoted}${range}`, isFile);
    } else if (bare !== undefined) {
      ref = withRange(bare, isFile) ?? withRange(bare.replace(TRAILING, ""), isFile);
    }
    if (ref === undefined) continue;
    const found: FileRef = ref;
    const same = (other: FileRef): boolean =>
      other.path === found.path && other.from === found.from && other.to === found.to;
    if (!refs.some(same)) refs.push(found);
  }
  return refs;
}

/**
 * The control with prompts' file mentions turned into attachments: the files the workspace lists
 * and the prompt names go to the runtime as references, so it reads them, not the client.
 */
export function withMentions(
  control: RuntimeControl,
  deps: {
    readonly config: Store<SypiConfig>;
    readonly workspace: string;
    readonly sources: Pick<ComposerSources, "paths">;
    /** Mentions of image files become images instead of text attachments. */
    readonly intake?: Pick<ImageIntake, "isImage" | "load">;
  },
): RuntimeControl {
  async function send(
    text: string,
    attachments?: readonly FileRef[],
    images?: readonly ImagePart[],
  ) {
    if (attachments !== undefined) return control.send(text, attachments, images);
    const { fileEnabled, filePrefix, maxMentions } = deps.config.get().composer;
    let refs: FileRef[] = [];
    if (fileEnabled) {
      try {
        const paths = await deps.sources.paths(deps.workspace, new AbortController().signal);
        const files = new Set(paths.filter((path) => !path.endsWith("/")));
        refs = parseMentions(text, filePrefix, (path) => files.has(path)).slice(0, maxMentions);
      } catch (error) {
        // Refused, so the draft stays; a prompt that mentions nothing loses nothing and goes out.
        if (parseMentions(text, filePrefix, () => true).length > 0) {
          const why = error instanceof Error ? error.message : String(error);
          return {
            ok: false as const,
            reason: `Not sent: the workspace files could not be listed, so nothing can be attached (${why}).`,
          };
        }
      }
    }
    if (deps.intake === undefined) return control.send(text, refs, images);
    const split = await splitImageMentions(refs, { ...deps, intake: deps.intake });
    if (!split.ok) return split;
    return control.send(text, split.files, [...(images ?? []), ...split.images]);
  }
  // Everything but `send` (context, compaction, library...) passes through untouched.
  return new Proxy(control, {
    get: (target, key) => (key === "send" ? send : Reflect.get(target, key)),
  });
}
