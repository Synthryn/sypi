import { ActionBar } from "@synthryn/sypi-coding-agent/extension-api";
const BROWSE_ACTION_KEYS = new Set([" ", "i", "I", "r", "A"]);
export function isBrowseActionKey(key) {
  return BROWSE_ACTION_KEYS.has(key);
}
export function createPickerInputLayer(onKey) {
  return {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") onKey(event.data);
    },
  };
}
export function createPickerCancelClaim(isActive, onKey) {
  return {
    rung: "focused-layer",
    isActive,
    settle: (gesture) => onKey(gesture.data),
  };
}
export function createBrowseActionBar(options) {
  const actions = [
    {
      id: "toggle",
      value: "toggle",
      keys: [" "],
      keyHint: "space",
      label: "mark",
      enabled: (state) => state.action === "install",
    },
    {
      id: "install-selected",
      value: "install-selected",
      keys: ["i", "I"],
      keyHint: "i/I",
      label: (state) => `install ${state.selectedCount}`,
      enabled: (state) => state.selectedCount > 0,
    },
    ...(options.includeRefresh
      ? [{ id: "refresh", value: "refresh", keys: ["r"], label: "refresh" }]
      : []),
    ...(options.includeInstallAll
      ? [
          {
            id: "install-all",
            value: "install-all",
            keys: ["A"],
            label: "install all (debug)",
            enabled: (state) => state.debugInstallAll,
          },
        ]
      : []),
  ];
  return new ActionBar({
    actions,
    getState: options.getState,
    onAction: ({ value }) => options.onAction(value),
    onCancel: options.onCancel,
    regionIdPrefix: "extension-picker-browse-action",
    legend: false,
    theme: options.theme,
  });
}
function confirmActionBar(id, actions, options) {
  return new ActionBar({
    actions,
    getState: options.getState,
    onAction: ({ value }) => options.onAction(value),
    onCancel: options.onCancel,
    onFocusChange: options.onFocusChange,
    layout: "list",
    regionIdPrefix: id,
    legend: false,
    theme: options.theme,
  });
}
export function createInstallConfirmActionBar(options) {
  return confirmActionBar(
    "extension-picker-confirm",
    [
      { id: "npm", value: 0, keys: ["1"], label: "npm install" },
      { id: "git", value: 1, keys: ["2"], label: "script install" },
      {
        id: "local",
        value: 2,
        keys: ["3"],
        label: (state) =>
          state.row?.localSource === undefined ? "local checkout (unavailable)" : "local checkout",
      },
      { id: "cancel", value: 3, keys: ["x"], label: "cancel" },
    ],
    options,
  );
}
export function createRemoveConfirmActionBar(options) {
  return confirmActionBar(
    "extension-picker-confirm",
    [
      { id: "remove", value: 0, keys: ["y"], label: "remove now" },
      { id: "cancel", value: 1, keys: ["n"], label: "cancel" },
    ],
    options,
  );
}
export function createBulkConfirmActionBar(options) {
  return confirmActionBar(
    "extension-picker-bulk-confirm",
    [
      { id: "install-all", value: 0, keys: ["y"], label: "install all" },
      { id: "cancel", value: 1, keys: ["n"], label: "cancel" },
    ],
    options,
  );
}
export function createResultActionBar(options) {
  return new ActionBar({
    actions: [{ id: "close", value: "close", keys: ["x"], label: "close" }],
    getState: () => undefined,
    onAction: options.onClose,
    onCancel: options.onClose,
    regionIdPrefix: "extension-picker-result",
    legend: false,
    theme: options.theme,
  });
}
