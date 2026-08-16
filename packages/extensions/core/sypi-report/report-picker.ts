import type { Component, TuiInputLayer } from "@synthryn/sypi-tui";
import {
  ActionBar,
  BoardShell,
  buildReportBoardRows,
  getSelectListTheme,
  Picker,
  type PickerTheme,
  type ReportBoardAction,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { StoredReportRecord } from "@synthryn/sypi-coding-agent/extension-report";

const REPORT_LIST_LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
  regionIdPrefix: "select-item",
} as const;

type ReportControl = "copy" | "new" | "delete" | "toggle";

export function createReportPicker(
  records: readonly StoredReportRecord[],
  archivedView: boolean,
  done: (action: ReportBoardAction | undefined) => void,
  listTheme: PickerTheme = getSelectListTheme(),
): Component {
  const picker = new Picker<string>({
    items: buildReportBoardRows(records, Date.now()),
    selectedIndex: 0,
    theme: listTheme,
    layout: REPORT_LIST_LAYOUT,
    maxVisibleRows: 12,
    legend: false,
    emptyState: archivedView ? "no archived reports" : "no open reports",
    onSelect: ({ value }): void => done({ kind: "view", id: value }),
    onCancel: (): void => done(undefined),
  });
  const selectedRecord = (): StoredReportRecord | undefined => {
    const id = picker.getSelection()?.value;
    return id === undefined ? undefined : records.find((record) => record.id === id);
  };
  const controls = new ActionBar<ReportControl, StoredReportRecord | undefined>({
    actions: [
      ...(archivedView
        ? []
        : [
            {
              id: "copy",
              value: "copy" as const,
              keys: ["y", "c"],
              keyHint: "y/c",
              label: "copy + archive",
            },
            {
              id: "new",
              value: "new" as const,
              keys: ["n"],
              keyHint: "n",
              label: "new report",
            },
          ]),
      {
        id: "delete",
        value: "delete",
        keys: ["d"],
        keyHint: "d",
        label: "delete selected",
        enabled: (record): boolean => record !== undefined,
      },
      {
        id: "toggle",
        value: "toggle",
        keys: ["a"],
        keyHint: "a",
        label: archivedView ? "open reports" : "archived reports",
      },
    ],
    getState: selectedRecord,
    onAction: ({ value, state }): void => {
      if (value === "delete") {
        if (state !== undefined) done({ kind: "delete", id: state.id });
        return;
      }
      done({ kind: value });
    },
    onCancel: (): void => done(undefined),
    regionIdPrefix: "report-action",
    legend: false,
    theme: {
      action: (text): string => text,
      focused: (text): string => text,
      disabled: (text): string => text,
    },
  });
  const shell = new BoardShell({
    body: picker,
    footer: (width, context): string[] => controls.render(width, context),
    childOwnership: "borrowed",
  });
  const actionKeys = new Set(["a", "c", "d", "n", "y"]);
  const handleInput = (data: string): void => {
    if (actionKeys.has(data)) {
      controls.handleInput(data);
      return;
    }
    shell.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
      else shell.inputLayer?.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    get pointerPolicy() {
      return shell.inputLayer?.pointerPolicy ?? "full";
    },
    render: (width, context): string[] => shell.render(width, context),
    renderViewport: (width, rows, context): string[] => shell.renderViewport(width, rows, context),
    handleInput,
    invalidate: (): void => {
      shell.invalidate();
      controls.invalidate();
    },
    dispose: (): void => {
      shell.dispose();
      controls.dispose();
    },
  };
}
