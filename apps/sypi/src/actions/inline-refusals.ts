import { sessionPrivate } from "../config/domains/privacy.ts";
import { uiMode } from "../config/domains/ui.ts";
import type { Settings } from "../config/settings.ts";

/** Why a private session is never drawn inline. */
export const PRIVATE_INLINE =
  "A private session is not written outside SyPi, so it is not shown inline.";

/** What a start says when the person asked for inline and a private session got Minimal instead. */
export function privateInlineProblems(settings: Settings): string[] {
  return settings.get(uiMode) === "inline" && settings.get(sessionPrivate) ? [PRIVATE_INLINE] : [];
}

/** Why an action does nothing in the inline presentation, or undefined when it works there. */
export function inlineRefusal(id: string): string | undefined {
  const scrolls = id.startsWith("transcript.");
  const reason =
    scrolls || id === "find.open" || id === "outline.open"
      ? "the conversation is in your terminal's scrollback; scroll and search it there"
      : id === "tool.expandLast"
        ? "what is already in scrollback cannot be redrawn"
        : id === "session.scrollback"
          ? "the conversation is already in your terminal's scrollback"
          : id === "tour.run" ||
              id === "sidebar.left.toggle" ||
              id === "sidebar.right.toggle" ||
              id.startsWith("split.")
            ? "there is no full screen"
            : undefined;
  return reason === undefined
    ? undefined
    : `Not available inline: ${reason}. /ui full switches back.`;
}
