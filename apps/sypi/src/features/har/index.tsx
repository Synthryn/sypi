import type { Feature } from "../feature.ts";
import type { HarIntake } from "./intake.ts";
import { HarTray } from "./tray.tsx";

export { withHars } from "./control.ts";
export { createHarIntake, type HarIntake } from "./intake.ts";

/** HAR captures the person attaches to a prompt: the chips of `composer.attachments.har` for `intake`'s drafts. */
export const harFeature = (intake: HarIntake): Feature => ({
  id: "har",
  install({ slots, client }) {
    slots.declare("composer.attachments.har", () => <HarTray client={client} intake={intake} />);
    return () => undefined;
  },
});
