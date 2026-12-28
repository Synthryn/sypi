import type { Feature } from "../feature.ts";
import { sweepOpenerFolders } from "../../open-external.ts";
import { type ImageIntake } from "./intake.ts";
import { AttachmentTray } from "./tray.tsx";
import { fill } from "../../text/template.ts";

export { withImages } from "./control.ts";
export { createImageIntake, localImageSource, type ImageIntake } from "./intake.ts";

/**
 * Images the person attaches to a prompt: the chips of `composer.attachments` for `intake`'s drafts.
 * Pasting a path and sending are in the composer; drawing results is in the tool cards.
 */
export const imagesFeature = (intake: ImageIntake): Feature => ({
  id: "images",
  install({ slots, client, actions, config }) {
    void sweepOpenerFolders();
    slots.declare("composer.attachments", () => <AttachmentTray client={client} intake={intake} />);
    return actions.provide({
      id: "images.attach",
      title: "Attach a picture",
      palette: false,
      async run(path) {
        const sessionId = client.get().activeSessionId;
        if (sessionId === undefined || path === undefined || path === "")
          return { ok: false, reason: "No session to attach to" };
        const { maxPerPrompt, tooMany } = config.get().images;
        if ((intake.drafts.get()[sessionId]?.length ?? 0) >= maxPerPrompt)
          return { ok: false, reason: fill(tooMany, { count: maxPerPrompt }) };
        const loaded = await intake.load(path, "");
        if (!loaded.ok) return { ok: false, reason: loaded.reason };
        intake.add(sessionId, loaded.image);
        return { ok: true };
      },
    });
  },
});
