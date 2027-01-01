import type { AreaId } from "./model.ts";

/** The shortcut sheet's rows by area, in the order they are listed; actions the table lacks follow their area's rows. */
const ROWS: Readonly<Record<Exclude<AreaId, "plugins">, readonly string[]>> = {
  global: [
    "palette.open",
    "settings.open",
    "session.new",
    "session.switch",
    "model.cycle",
    "model.cycleBack",
    "theme.next",
    "sidebar.left.toggle",
    "sidebar.right.toggle",
    "focus.next",
    "focus.previous",
    "center.open",
    "toast.focus",
    "contextmenu.open",
    "focus.toggle",
    "cheatsheet.open",
    "app.redraw",
    "app.reconnect",
    "home.focus",
    "projects.open",
    "run.stop",
    "run.stopContinue",
    "app.quit",
    "app.suspend",
  ],
  composer: [
    "session.send",
    "composer.newline",
    "composer.interrupt",
    "composer.eof",
    "composer.pasteImage",
    "composer.editDraft",
    "prompt.history.search",
    "message.edit.last",
    "message.retryLast",
    "plan.toggle",
    "thinking.toggle",
    "tools.activity.cycle",
    "goal.toggle",
    "goal.complete",
  ],
  transcript: [
    "find.open",
    "tool.expandLast",
    "todos.toggle",
    "todos.togglePhase",
    "transcript.jumpTail",
    "transcript.top",
    "transcript.previousTurn",
    "transcript.nextTurn",
    "transcript.pageUp",
    "transcript.pageDown",
    "transcript.lineUp",
    "transcript.lineDown",
    "transcript.halfPageUp",
    "transcript.halfPageDown",
  ],
  approvals: [
    "approval.allowOnce",
    "approval.allowSession",
    "approval.allowAlways",
    "approval.deny",
    "approval.scrollUp",
    "approval.scrollDown",
    "approval.pageUp",
    "approval.pageDown",
  ],
  panes: [
    "split.toggle",
    "split.wider",
    "split.narrower",
    "panes.lazygit.open",
    "panes.nvim.open",
    "panes.fullscreen",
    "pane.escape",
  ],
};

const AREA_OF = new Map<string, AreaId>();
const POSITION = new Map<string, number>();
for (const [area, ids] of Object.entries(ROWS)) {
  ids.forEach((id, at) => {
    AREA_OF.set(id, area as AreaId);
    POSITION.set(id, at);
  });
}

/** The area the table gives a core action, if it has a row. */
export const tableArea = (id: string): AreaId | undefined => AREA_OF.get(id);

/** The row's place in its area; unlisted actions sort after the listed ones. */
export const tablePosition = (id: string): number => POSITION.get(id) ?? POSITION.size;
