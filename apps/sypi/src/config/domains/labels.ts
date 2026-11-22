import { textSetting } from "../registry.ts";

const label = (id: string, value: string, description: string, name: string) =>
  textSetting({
    id: `labels.${id}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Text", group: "Labels", label: name },
  });

export const labelTitle = label("title", "SyPi", "Title in the header.", "Title");
export const labelEmptyTranscript = label(
  "emptyTranscript",
  "Nothing here yet. Start a conversation below.",
  "Shown while the transcript is empty.",
  "Empty transcript",
);
export const labelComposerPlaceholder = label(
  "composerPlaceholder",
  "Message SyPi",
  "Placeholder in the empty composer.",
  "Composer placeholder",
);
export const labelStatusPlaceholder = label(
  "statusPlaceholder",
  "status line",
  "Status line text while the runtime is not attached.",
  "Status placeholder",
);
