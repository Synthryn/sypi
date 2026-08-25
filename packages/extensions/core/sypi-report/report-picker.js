import {
  ActionBar,
  BoardShell,
  buildReportBoardRows,
  getSelectListTheme,
  Picker,
} from "@synthryn/sypi-coding-agent/extension-api";
const REPORT_LIST_LAYOUT = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
  regionIdPrefix: "select-item",
};
export function createReportPicker(records, archivedView, done, listTheme = getSelectListTheme()) {
  const picker = new Picker({
    items: buildReportBoardRows(records, Date.now()),
    selectedIndex: 0,
    theme: listTheme,
    layout: REPORT_LIST_LAYOUT,
    maxVisibleRows: 12,
    legend: false,
    emptyState: archivedView ? "no archived reports" : "no open reports",
    onSelect: ({ value }) => done({ kind: "view", id: value }),
    onCancel: () => done(undefined),
  });
  const selectedRecord = () => {
    const id = picker.getSelection()?.value;
    return id === undefined ? undefined : records.find((record) => record.id === id);
  };
  const controls = new ActionBar({
    actions: [
      ...(archivedView
        ? []
        : [
            {
              id: "copy",
              value: "copy",
              keys: ["y", "c"],
              keyHint: "y/c",
              label: "copy + archive",
            },
            {
              id: "new",
              value: "new",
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
        enabled: (record) => record !== undefined,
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
    onAction: ({ value, state }) => {
      if (value === "delete") {
        if (state !== undefined) done({ kind: "delete", id: state.id });
        return;
      }
      done({ kind: value });
    },
    onCancel: () => done(undefined),
    regionIdPrefix: "report-action",
    legend: false,
    theme: {
      action: (text) => text,
      focused: (text) => text,
      disabled: (text) => text,
    },
  });
  const shell = new BoardShell({
    body: picker,
    footer: (width, context) => controls.render(width, context),
    childOwnership: "borrowed",
  });
  const actionKeys = new Set(["a", "c", "d", "n", "y"]);
  const handleInput = (data) => {
    if (actionKeys.has(data)) {
      controls.handleInput(data);
      return;
    }
    shell.handleInput(data);
  };
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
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
    render: (width, context) => shell.render(width, context),
    renderViewport: (width, rows, context) => shell.renderViewport(width, rows, context),
    handleInput,
    invalidate: () => {
      shell.invalidate();
      controls.invalidate();
    },
    dispose: () => {
      shell.dispose();
      controls.dispose();
    },
  };
}
