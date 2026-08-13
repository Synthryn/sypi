import {
  type Component,
  Key,
  matchesKey,
  type RenderContext,
  SelectList,
  type SelectListTheme,
  Text,
} from "@synthryn/sypi-tui";
import { ScrollFrame } from "../../../core/tui/scroll-frame.ts";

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
  const stats = new ScrollFrame({
    child: text,
    childOwnership: "borrowed",
    columns: 1,
    rows: 1,
    id: "session-stats-scroll",
    scrollbar: "auto",
    scrollbarTheme: {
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
    stats.setViewport(width, statsRows);
    const separator = separatorRows === 0 ? [] : [""];
    return [
      ...stats.renderViewport(width, statsRows, sessionStatsContext(context)),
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

function remapSessionStatsContext(current: RenderContext): RenderContext {
  return {
    publish: (region): void => {
      current.publish({
        ...region,
        id: region.id === "session-stats-scroll-viewport" ? "session-stats-scroll" : region.id,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      remapSessionStatsContext(current.offset(rows, columns)),
    ...(current.setBounds === undefined
      ? {}
      : {
          setBounds: (bounds, anchor): void => current.setBounds?.(bounds, anchor),
        }),
  };
}

function sessionStatsContext(context: RenderContext | undefined): RenderContext | undefined {
  return context === undefined ? undefined : remapSessionStatsContext(context);
}
