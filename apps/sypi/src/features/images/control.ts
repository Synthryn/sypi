import type { SypiConfig } from "../../config/schema.ts";
import type { FileRef, ImagePart, RuntimeControl } from "../../runtime/control.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { type ImageAttachment, type ImageIntake } from "./intake.ts";
import { fill } from "../../text/template.ts";

/** The model the session uses and whether it reads images (`null`: the provider did not say). */
export interface ModelVision {
  readonly model: string;
  readonly vision: boolean | null;
}

/** Looks the session's model up in the runtime's model list; `undefined` when none is selected. */
export async function modelVision(models: ModelsSource): Promise<ModelVision | undefined> {
  const listing = await models.models();
  if (!listing.ok) return undefined;
  const entry = listing.models.find((candidate) => candidate.key === listing.current);
  return entry === undefined ? undefined : { model: entry.name, vision: entry.vision };
}

const part = (image: ImageAttachment): ImagePart => ({
  name: image.name,
  mimeType: image.mimeType,
  data: image.data,
});

/**
 * The control with the session's attached images sent along with each prompt. A model that does not
 * read images refuses the prompt (nothing is dropped silently, the images stay attached); once the
 * runtime admitted it, the images are no longer drafts.
 */
export function withImages(
  control: RuntimeControl,
  deps: {
    readonly client: ClientStore;
    readonly config: Store<SypiConfig>;
    readonly intake: ImageIntake;
    readonly model: () => Promise<ModelVision | undefined>;
  },
): RuntimeControl {
  async function send(
    text: string,
    attachments?: readonly FileRef[],
    images?: readonly ImagePart[],
  ) {
    const sessionId = deps.client.get().activeSessionId;
    const drafted = sessionId === undefined ? [] : (deps.intake.drafts.get()[sessionId] ?? []);
    const all = [...drafted.map(part), ...(images ?? [])];
    if (all.length === 0) return control.send(text, attachments, images);
    const t = deps.config.get().images;
    if (t.block) return { ok: false as const, reason: t.blocked };
    if (all.length > t.maxPerPrompt)
      return { ok: false as const, reason: fill(t.tooMany, { count: t.maxPerPrompt }) };
    const known = await deps.model();
    const refuses =
      known?.vision === false || (known?.vision !== true && t.unknownVision === "refuse");
    // A vision model the person bound reads the images the session's own model cannot.
    if (refuses && deps.config.get().modelRoles.roles.vision === undefined)
      return {
        ok: false as const,
        reason: fill(t.noVision, { model: known?.model ?? "The model" }),
      };
    const result = await control.send(text, attachments, all);
    if (result.ok && sessionId !== undefined) deps.intake.clear(sessionId);
    return result;
  }
  return new Proxy(control, {
    get: (target, key) => (key === "send" ? send : Reflect.get(target, key)),
  });
}

/**
 * The prompt's `@path` mentions that name image files, loaded as images, and the rest unchanged.
 * Refuses with the reason when a mentioned image cannot be read.
 */
export async function splitImageMentions(
  refs: readonly FileRef[],
  deps: {
    readonly config: Store<SypiConfig>;
    readonly intake: Pick<ImageIntake, "isImage" | "load">;
    readonly workspace: string;
  },
): Promise<
  | { readonly ok: true; readonly files: FileRef[]; readonly images: ImagePart[] }
  | { readonly ok: false; readonly reason: string }
> {
  if (!deps.config.get().images.attachMentions) return { ok: true, files: [...refs], images: [] };
  const files: FileRef[] = [];
  const images: ImagePart[] = [];
  for (const ref of refs) {
    if (ref.from !== undefined || !deps.intake.isImage(ref.path)) {
      files.push(ref);
      continue;
    }
    const loaded = await deps.intake.load(ref.path, deps.workspace);
    if (!loaded.ok) return loaded;
    images.push(part(loaded.image));
  }
  return { ok: true, files, images };
}
