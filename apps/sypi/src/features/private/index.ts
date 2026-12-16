import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";

const render: SegmentRender = ({ config }) => {
  const { private: isPrivate, offline, privateLabel, offlineLabel, localLabel } = config.privacy;
  const text = [isPrivate ? privateLabel : "", offline ? offlineLabel : ""]
    .filter((label) => label !== "")
    .join(" · ");
  if (text !== "") return { text, tone: "warning" };
  return isPrivate || offline || localLabel === "" ? null : { text: localLabel, tone: "neutral" };
};

/** The status line says so while the session is private or offline; each label is a setting, and empty hides it. */
export const privacyIndicator: Feature = {
  id: "privacy-indicator",
  install({ slots }) {
    const segment = slots.register({
      slot: "statusline.segment.privacy",
      owner: "privacy-indicator",
      op: { kind: "add" },
      render,
    });
    return () => {
      if (segment.ok) segment.registration.dispose();
    };
  },
};
