import type { Feature } from "../feature.ts";
import type { ImageIntake } from "./intake.ts";
import { AttachmentTray } from "./tray.tsx";

export { modelVision, splitImageMentions, withImages, type ModelVision } from "./control.ts";
export { createImageIntake, localImageSource, type ImageIntake } from "./intake.ts";

/**
 * Images the person attaches to a prompt: the chips of `composer.attachments` for `intake`'s drafts.
 * Pasting a path and sending are in the composer; drawing results is in the tool cards.
 */
export const imagesFeature = (intake: ImageIntake): Feature => ({
  id: "images",
  install({ slots, client }) {
    slots.declare("composer.attachments", () => <AttachmentTray client={client} intake={intake} />);
    return () => undefined;
  },
});
