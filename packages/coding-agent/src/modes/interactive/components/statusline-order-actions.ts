import { type RenderContext, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import { ACTION_GAP, ACTION_INDENT, type EditorAction } from "./statusline-order-rows.ts";
import { theme } from "../theme/theme.ts";

export interface StatuslineOrderActionOptions {
  readonly width: number;
  readonly row: number;
  readonly context?: RenderContext;
  readonly view: "category" | "order";
  readonly confirmingRestore: boolean;
  readonly pinned: boolean;
  readonly showView: boolean;
  readonly onToggleView: () => void;
  readonly onCommitRestore: () => void;
  readonly onCancelRestore: () => void;
  readonly onClose: () => void;
  readonly onMoveUp: () => void;
  readonly onMoveDown: () => void;
  readonly onRestoreDefaults: () => void;
  readonly onApply: () => void;
  readonly onCancel: () => void;
}

/** Footer buttons mirror the keys in the legend and keep pointer regions aligned. */
export function renderStatuslineOrderActions(
  options: StatuslineOrderActionOptions,
): readonly string[] {
  const viewAction: EditorAction = {
    id: "statusline-view",
    text: options.view === "category" ? "advanced order" : "category view",
    run: options.onToggleView,
  };
  const viewActions = options.showView ? [viewAction] : [];
  const candidates: readonly EditorAction[] = options.confirmingRestore
    ? [
        {
          id: "statusline-defaults-confirm",
          text: "confirm restore",
          run: options.onCommitRestore,
        },
        { id: "statusline-defaults-cancel", text: "cancel", run: options.onCancelRestore },
      ]
    : options.pinned
      ? [...viewActions, { id: "statusline-close", text: "close", run: options.onClose }]
      : [
          ...(options.view === "order"
            ? [
                { id: "statusline-move-up", text: "↑ move up", run: options.onMoveUp },
                { id: "statusline-move-down", text: "↓ move down", run: options.onMoveDown },
              ]
            : []),
          ...viewActions,
          {
            id: "statusline-defaults",
            text: "restore defaults",
            run: options.onRestoreDefaults,
          },
          { id: "statusline-apply", text: "apply", run: options.onApply },
          { id: "statusline-cancel", text: "cancel", run: options.onCancel },
        ];

  // Keep every action reachable at narrow widths by wrapping whole buttons
  // onto another footer row instead of silently dropping the trailing ones.
  const actionRows: EditorAction[][] = [];
  let currentRow: EditorAction[] = [];
  let currentWidth = ACTION_INDENT;
  for (const action of candidates) {
    const actionWidth = visibleWidth(action.text);
    const gap = currentRow.length === 0 ? 0 : visibleWidth(ACTION_GAP);
    if (currentRow.length > 0 && currentWidth + gap + actionWidth > options.width) {
      actionRows.push(currentRow);
      currentRow = [];
      currentWidth = ACTION_INDENT;
    }
    currentRow.push(action);
    currentWidth += (currentRow.length === 1 ? 0 : visibleWidth(ACTION_GAP)) + actionWidth;
  }
  if (currentRow.length > 0) actionRows.push(currentRow);

  const lines = actionRows.map((actions, rowIndex) => {
    let column = ACTION_INDENT;
    for (const action of actions) {
      const actionWidth = visibleWidth(action.text);
      if (column < options.width && column + actionWidth <= options.width) {
        options.context?.publish({
          id: action.id,
          column,
          // The blank spacer this returns comes first, so the buttons sit one
          // row below the caller's cursor.
          row: options.row + 1 + rowIndex,
          width: actionWidth,
          height: 1,
          clickOnly: true,
          handlePointer: (intent) => {
            if (intent.kind === "activate") action.run();
          },
        });
      }
      column += actionWidth + visibleWidth(ACTION_GAP);
    }
    return truncateToWidth(
      theme.fg(
        "dim",
        `${" ".repeat(ACTION_INDENT)}${actions.map((action) => action.text).join(ACTION_GAP)}`,
      ),
      options.width,
      "",
    );
  });
  return ["", ...lines];
}
