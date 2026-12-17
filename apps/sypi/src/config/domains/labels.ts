import { textSetting } from "../registry.ts";

const label = (id: string, value: string, description: string, name: string) =>
  textSetting({
    id: `labels.${id}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Labels", group: "Labels", label: name },
  });

export const labelTitle = label("title", "SyPi", "Title in the header.", "Title");
export const labelEmptyTranscript = label(
  "emptyTranscript",
  "Nothing here yet. Start a conversation below.",
  "Shown while the transcript is empty.",
  "Empty transcript",
);
export const labelComposerPlaceholder = textSetting({
  id: "labels.composerPlaceholder",
  default: "Message SyPi",
  empty: true,
  description: "Placeholder in the empty composer.",
  ui: { tab: "Composer", group: "Hint", label: "Placeholder" },
});
export const labelComposerQueuePlaceholder = textSetting({
  id: "labels.composerQueuePlaceholder",
  default: "Queue a message (enter)",
  empty: true,
  description: "Placeholder in the empty Zen composer while a run is going.",
  ui: { tab: "Composer", group: "Hint", label: "Queue placeholder" },
});
