import type { ActionMeta } from "../../actions/registry.ts";

export const TABS_NEXT = "tabs.next";
export const TABS_PREVIOUS = "tabs.previous";
export const TABS_CLOSE = "tabs.close";
export const TABS_MOVE_LEFT = "tabs.moveLeft";
export const TABS_MOVE_RIGHT = "tabs.moveRight";
/** Tabs `alt+1` to `alt+9` jump to by position. */
export const TABS_GOTO_COUNT = 9;
export const tabsGoto = (position: number): string => `tabs.goto.${position}`;

const GOTO = Array.from({ length: TABS_GOTO_COUNT }, (_, at) => at + 1);

/** The shipped session-tab actions, declared with the other defaults so their chords are bound at start. */
export function tabActionMeta(): ActionMeta[] {
  return [
    { id: TABS_NEXT, title: "Next tab", keys: ["ctrl+tab"] },
    { id: TABS_PREVIOUS, title: "Previous tab", keys: ["ctrl+shift+tab"] },
    { id: TABS_CLOSE, title: "Close tab", keys: ["alt+w"] },
    { id: TABS_MOVE_LEFT, title: "Move tab left", keys: ["alt+shift+left"] },
    { id: TABS_MOVE_RIGHT, title: "Move tab right", keys: ["alt+shift+right"] },
    ...GOTO.map((position) => ({
      id: tabsGoto(position),
      title: `Go to tab ${position}`,
      keys: [`alt+${position}`],
      palette: false,
    })),
  ];
}

/** Parity exceptions: the pointer route to a tab by position is clicking it. */
export const TAB_PARITY: Readonly<Record<string, string>> = Object.fromEntries(
  GOTO.map((position) => [tabsGoto(position), "pointer route is clicking the tab itself"]),
);
