import type { AreaId } from "./model.ts";

/** The shortcut sheet's rows by area, in the order they are listed; actions the table lacks follow their area's rows. */
const ROWS: Readonly<Record<Exclude<AreaId, "plugins">, readonly string[]>> = {
  global: [
    "Command palette",
    "Settings",
    "New session",
    "Switch session",
    "Next model",
    "Previous model",
    "Next theme",
    "Toggle left sidebar",
    "Toggle right sidebar",
    "Focus next region",
    "Focus previous region",
    "Notification center",
    "Open context menu",
    "Focus mode",
    "Hotkeys",
    "Redraw screen",
    "Focus the home dashboard",
    "Projects",
    "Stop current task",
    "Stop and continue queue",
    "Quit",
    "Suspend to shell",
  ],
  composer: [
    "Send message",
    "Insert newline",
    "Clear draft, or quit when empty",
    "Quit when the draft is empty",
    "Paste image from clipboard",
    "Edit draft in editor",
    "Search prompt history",
    "Edit last message",
    "Retry last request",
    "Edit the last queued message",
    "Toggle plan mode",
    "Show or hide thinking",
    "Cycle tool activity",
  ],
  transcript: [
    "Find in conversation",
    "Expand last tool card",
    "Collapse or expand the todo list",
    "Collapse or expand the current todo phase",
    "Jump to live tail",
    "Scroll to top",
    "Previous turn",
    "Next turn",
    "Scroll up a page",
    "Scroll down a page",
    "Scroll up",
    "Scroll down",
    "Scroll up half a page",
    "Scroll down half a page",
  ],
  approvals: [
    "Approval: allow once",
    "Approval: allow for this session",
    "Approval: always allow",
    "Approval: deny",
    "Approval: scroll up",
    "Approval: scroll down",
    "Approval: page up",
    "Approval: page down",
  ],
  panes: [
    "Split view",
    "Split view: wider",
    "Split view: narrower",
    "Lazygit pane",
    "Neovim pane",
    "Pane full screen",
    "Remove the first queued message",
    "Leave pane focus",
  ],
};

const AREA_OF = new Map<string, AreaId>();
const POSITION = new Map<string, number>();
for (const [area, titles] of Object.entries(ROWS)) {
  titles.forEach((title, at) => {
    AREA_OF.set(title, area as AreaId);
    POSITION.set(title, at);
  });
}

/** The area the table gives a core action's title, if it has a row. */
export const tableArea = (title: string): AreaId | undefined => AREA_OF.get(title);

/** The row's place in its area; unlisted titles sort after the listed ones. */
export const tablePosition = (title: string): number => POSITION.get(title) ?? POSITION.size;
