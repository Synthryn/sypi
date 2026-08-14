import {
  ActionBar,
  type ActionBarAction,
  type ActionBarTheme,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { CancelClaim, TuiInputLayer } from "@synthryn/sypi-tui";

import type { ConfirmAction, PickerRow, RowAction } from "./picker-support.ts";

export type BrowseAction = "toggle" | "install-selected" | "refresh" | "install-all";

export interface BrowseActionState {
  readonly action: RowAction;
  readonly selectedCount: number;
  readonly debugInstallAll: boolean;
}

export interface ConfirmActionState {
  readonly row: PickerRow | undefined;
}

const BROWSE_ACTION_KEYS = new Set([" ", "i", "I", "r", "A"]);

export function isBrowseActionKey(key: string): boolean {
  return BROWSE_ACTION_KEYS.has(key);
}

export function createPickerInputLayer(onKey: (data: string) => void): TuiInputLayer {
  return {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") onKey(event.data);
    },
  };
}

export function createPickerCancelClaim(
  isActive: () => boolean,
  onKey: (data: string) => void,
): CancelClaim {
  return {
    rung: "focused-layer",
    isActive,
    settle: (gesture) => onKey(gesture.data),
  };
}

interface BrowseActionBarOptions {
  readonly getState: () => BrowseActionState;
  readonly includeRefresh: boolean;
  readonly includeInstallAll: boolean;
  readonly theme: ActionBarTheme;
  readonly onAction: (action: BrowseAction) => void;
  readonly onCancel: () => void;
}

export function createBrowseActionBar(
  options: BrowseActionBarOptions,
): ActionBar<BrowseAction, BrowseActionState> {
  const actions: Array<ActionBarAction<BrowseAction, BrowseActionState>> = [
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
      ? [{ id: "refresh", value: "refresh" as const, keys: ["r"], label: "refresh" }]
      : []),
    ...(options.includeInstallAll
      ? [
          {
            id: "install-all",
            value: "install-all" as const,
            keys: ["A"],
            label: "install all (debug)",
            enabled: (state: BrowseActionState) => state.debugInstallAll,
          },
        ]
      : []),
  ];
  return new ActionBar<BrowseAction, BrowseActionState>({
    actions,
    getState: options.getState,
    onAction: ({ value }) => options.onAction(value),
    onCancel: options.onCancel,
    regionIdPrefix: "extension-picker-browse-action",
    legend: false,
    theme: options.theme,
  });
}

interface ConfirmActionBarOptions {
  readonly getState: () => ConfirmActionState;
  readonly theme: ActionBarTheme;
  readonly onAction: (action: ConfirmAction) => void;
  readonly onCancel: () => void;
  readonly onFocusChange: () => void;
}

function confirmActionBar(
  id: string,
  actions: readonly ActionBarAction<ConfirmAction, ConfirmActionState>[],
  options: ConfirmActionBarOptions,
): ActionBar<ConfirmAction, ConfirmActionState> {
  return new ActionBar<ConfirmAction, ConfirmActionState>({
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

export function createInstallConfirmActionBar(
  options: ConfirmActionBarOptions,
): ActionBar<ConfirmAction, ConfirmActionState> {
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

export function createRemoveConfirmActionBar(
  options: ConfirmActionBarOptions,
): ActionBar<ConfirmAction, ConfirmActionState> {
  return confirmActionBar(
    "extension-picker-confirm",
    [
      { id: "remove", value: 0, keys: ["y"], label: "remove now" },
      { id: "cancel", value: 1, keys: ["n"], label: "cancel" },
    ],
    options,
  );
}

export function createBulkConfirmActionBar(
  options: ConfirmActionBarOptions,
): ActionBar<ConfirmAction, ConfirmActionState> {
  return confirmActionBar(
    "extension-picker-bulk-confirm",
    [
      { id: "install-all", value: 0, keys: ["y"], label: "install all" },
      { id: "cancel", value: 1, keys: ["n"], label: "cancel" },
    ],
    options,
  );
}

interface ResultActionBarOptions {
  readonly theme: ActionBarTheme;
  readonly onClose: () => void;
}

export function createResultActionBar(
  options: ResultActionBarOptions,
): ActionBar<"close", undefined> {
  return new ActionBar<"close", undefined>({
    actions: [{ id: "close", value: "close", keys: ["x"], label: "close" }],
    getState: () => undefined,
    onAction: options.onClose,
    onCancel: options.onClose,
    regionIdPrefix: "extension-picker-result",
    legend: false,
    theme: options.theme,
  });
}
