import type { SypiConfig } from "../../config/schema.ts";
import { afterAdoption } from "../../runtime/adoption-gate.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { withAnnotations } from "../annotate/control.ts";
import { annotateFeature, createAnnotations } from "../annotate/index.tsx";
import { withHars } from "../har/control.ts";
import type { HarIntake } from "../har/intake.ts";
import { modelVision, withImages } from "../images/control.ts";
import type { ImageIntake } from "../images/intake.ts";
import { withMentions } from "./mentions.ts";
import { createReferences, withReferences } from "./references.ts";
import type { ComposerSources } from "./sources.ts";

/**
 * What a sent prompt carries beyond its text, outermost last: `#12` issue or pull request references
 * the runtime's address router can read, HAR captures, images (a model without vision refuses them)
 * and `@` mentions. References come innermost so text someone else wrote in an issue is never read
 * for mentions or pictures.
 */
export function composerSendChain(deps: {
  readonly control: RuntimeControl;
  readonly models: ModelsSource;
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly workspace: string;
  readonly sources: Pick<ComposerSources, "paths">;
  readonly intake: ImageIntake;
  readonly hars: HarIntake;
  /** The attach still under way: a send made on the stand-in session waits for the real one. */
  readonly ready?: Promise<unknown> | undefined;
}) {
  const { client, config, intake, ready } = deps;
  const control = ready === undefined ? deps.control : afterAdoption(deps.control, client, ready);
  const references = createReferences(control, () => config.get().composer);
  const referenced = withReferences(control, { config: () => config.get().composer, references });
  const hared = withHars(referenced, { client, intake: deps.hars });
  const annotations = createAnnotations();
  const annotated = withAnnotations(hared, { client, config, annotations });
  const withPictures = withImages(annotated, {
    client,
    config,
    intake,
    model: () => modelVision(deps.models),
  });
  const mentions = { config, workspace: deps.workspace, sources: deps.sources, intake };
  return {
    references,
    control: withMentions(withPictures, mentions),
    /** The feature that pins the notes this chain sends. */
    annotate: annotateFeature(annotations),
  };
}
