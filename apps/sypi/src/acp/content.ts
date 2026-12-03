import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { FileRef, ImagePart } from "../runtime/control.ts";

/** A prompt block SyPi cannot take; the editor is told why and nothing is sent to the model. */
export class ContentError extends Error {}

/** What a prompt's blocks become for `control.send`. */
export interface PromptParts {
  readonly text: string;
  readonly files: readonly FileRef[];
  readonly images: readonly ImagePart[];
}

export interface ContentDeps {
  /** The real path of the workspace root. */
  readonly workspace: string;
  /** Whether the model can see pictures. */
  readonly images: boolean;
  /** Reads a file's text through the editor (its unsaved buffer); absent when SyPi reads from disk. */
  readonly readThroughEditor?: ((path: string) => Promise<string>) | undefined;
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** The workspace-relative path of a `file:` link, or `undefined` when it is another kind of link, missing or outside the workspace. */
function insideWorkspace(uri: string, workspace: string): { abs: string; rel: string } | undefined {
  if (!uri.startsWith("file:")) return undefined;
  try {
    const abs = realpathSync(fileURLToPath(uri));
    const rel = relative(workspace, abs);
    return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? undefined : { abs, rel };
  } catch {
    return undefined;
  }
}

const fenced = (uri: string, text: string): string => `[${uri}]\n\`\`\`\n${text}\n\`\`\``;

/** Turns the content blocks of `session/prompt` into the message, file mentions and pictures SyPi takes. */
export async function promptOf(blocks: unknown, deps: ContentDeps): Promise<PromptParts> {
  if (!Array.isArray(blocks) || blocks.length === 0)
    throw new ContentError("prompt must be a list of content blocks");
  const text: string[] = [];
  const files: FileRef[] = [];
  const images: ImagePart[] = [];
  const addImage = (mimeType: string | undefined, data: string | undefined): void => {
    if (mimeType === undefined || data === undefined || !IMAGE_TYPES.includes(mimeType))
      throw new ContentError("an image must be base64 PNG, JPEG, GIF or WebP data");
    if (!deps.images) throw new ContentError("the current model cannot read images");
    images.push({ name: `image-${images.length + 1}`, mimeType, data });
  };
  for (const block of blocks) {
    const type = isRecord(block) ? block["type"] : undefined;
    if (!isRecord(block) || typeof type !== "string")
      throw new ContentError("each prompt block needs a type");
    if (type === "text") {
      const body = block["text"];
      if (typeof body !== "string") throw new ContentError("a text block needs text");
      text.push(body);
    } else if (type === "image") addImage(str(block["mimeType"]), str(block["data"]));
    else if (type === "audio") throw new ContentError("audio is not supported");
    else if (type === "resource") {
      const resource = block["resource"];
      const uri = isRecord(resource) ? str(resource["uri"]) : undefined;
      if (!isRecord(resource) || uri === undefined)
        throw new ContentError("an embedded resource needs a uri");
      if (typeof resource["text"] === "string") text.push(fenced(uri, resource["text"]));
      else if (typeof resource["blob"] === "string")
        addImage(str(resource["mimeType"]), resource["blob"]);
      else throw new ContentError("an embedded resource needs text or a blob");
    } else if (type === "resource_link") {
      const uri = str(block["uri"]);
      if (uri === undefined) throw new ContentError("a resource link needs a uri");
      const local = insideWorkspace(uri, deps.workspace);
      if (local === undefined) text.push(`[${str(block["name"]) ?? uri}](${uri})`);
      else if (deps.readThroughEditor !== undefined)
        text.push(fenced(uri, await deps.readThroughEditor(local.abs)));
      else files.push({ path: local.rel });
    } else throw new ContentError(`prompt block type "${type}" is not supported`);
  }
  return { text: text.join("\n\n"), files, images };
}
