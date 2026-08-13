import {
  type Component,
  Key,
  matchesKey,
  type RenderContext,
  ScrollView,
  SelectList,
  type SelectListTheme,
  Text,
} from "@synthryn/sypi-tui";

export type SessionBoardAction = "export" | "import";

export const SESSION_BOARD_LEGEND =
  "up/down move · enter/click select · pgup/pgdn/wheel stats · esc close";

const DEFAULT_VIEWPORT_ROWS = 18;
const ACTION_ROWS = 2;

export function createSessionBoard(
  info: string,
  listTheme: SelectListTheme,
  done: (action: SessionBoardAction | undefined) => void,
): Component {
  const text = new Text(info, 0, 0);
  const stats = new ScrollView([], {
    height: 1,
    scrollbar: "auto",
    theme: {
      track: listTheme.scrollInfo,
      thumb: listTheme.selectedText,
    },
  });
  const actions = new SelectList(
    [
      {
        value: "export",
        label: "export",
        description: "write HTML or JSONL to a file",
      },
      {
        value: "import",
        label: "import",
        description: "replace this session from a JSONL file",
      },
    ],
    ACTION_ROWS,
    listTheme,
    {
      minPrimaryColumnWidth: 12,
      maxPrimaryColumnWidth: 20,
      regionIdPrefix: "session-action",
    },
  );
  actions.onSelect = (item): void => {
    if (item.value === "export" || item.value === "import") done(item.value);
  };
  actions.onCancel = (): void => done(undefined);

  const handleInput = (data: string): void => {
    if (
      matchesKey(data, Key.pageUp) ||
      matchesKey(data, Key.pageDown) ||
      matchesKey(data, Key.home) ||
      matchesKey(data, Key.end)
    ) {
      stats.handleInput(data);
      return;
    }
    actions.handleInput(data);
  };

  const renderViewport = (width: number, rows: number, context?: RenderContext): string[] => {
    const availableRows = Math.max(1, Math.floor(rows));
    actions.setMaxVisible(availableRows <= ACTION_ROWS ? 1 : ACTION_ROWS);
    const actionLines = actions.render(width);
    if (availableRows <= ACTION_ROWS) {
      return actions.render(width, context).slice(0, availableRows);
    }

    const separatorRows = availableRows > actionLines.length + 1 ? 1 : 0;
    const statsRows = Math.max(1, availableRows - actionLines.length - separatorRows);
    stats.setLines(text.render(width));
    stats.setHeight(statsRows);
    context?.publish({
      id: "session-stats-scroll",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: statsRows,
      wheelOnly: true,
      handlePointer: (intent): void => {
        if (intent.kind === "scroll") stats.scrollBy(intent.delta);
      },
    });
    const separator = separatorRows === 0 ? [] : [""];
    return [
      ...stats.render(width),
      ...separator,
      ...actions.render(width, context?.offset(statsRows + separatorRows)),
    ];
  };

  return {
    render: (width: number, context?: RenderContext): string[] =>
      renderViewport(width, DEFAULT_VIEWPORT_ROWS, context),
    renderViewport,
    handleInput,
    invalidate: (): void => {
      text.invalidate();
      stats.invalidate();
      actions.invalidate();
    },
    cancelClaim: actions.cancelClaim,
    inputLayer: {
      pointerPolicy: "full",
      handleInput: (event): void => {
        if (event.type === "key") handleInput(event.data);
      },
    },
  };
}
