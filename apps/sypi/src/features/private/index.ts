import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";

const render: SegmentRender = ({ config, app, sessionId }) => {
  const {
    private: isPrivate,
    offline,
    privateLabel,
    keptLabel,
    offlineLabel,
    localLabel,
  } = config.privacy;
  // A private run may show a session it did not start, whose messages stay.
  const kept =
    app.erasedAtEnd !== undefined &&
    sessionId !== undefined &&
    sessionId !== CONNECTING_SESSION &&
    !app.erasedAtEnd.includes(sessionId);
  const text = [isPrivate ? (kept ? keptLabel : privateLabel) : "", offline ? offlineLabel : ""]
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
