import { boolSetting, textSetting, type SettingDefinition } from "../registry.ts";

const text = (key: string, value: string, description: string, label: string) =>
  textSetting({
    id: `leftovers.${key}`,
    default: value,
    empty: false,
    description,
    ui: { tab: "Text", group: "Interrupted work", label },
  });

export const leftoversEnabled = boolSetting({
  id: "leftovers.enabled",
  default: true,
  description:
    "Show a card for isolated child worktrees an interrupted runtime left with unsettled changes.",
  ui: { tab: "Appearance", group: "Interrupted work", label: "Show interrupted work" },
});
export const leftoversTitle = text(
  "title",
  "An interrupted run left isolated work with unsettled changes:",
  "Heading of the card listing the leftover isolated worktrees.",
  "Card heading",
);
export const leftoversRow = text(
  "row",
  "{branch} \u00b7 {count} files",
  "One leftover; {branch}, {count} (changed files) and {files} (their names) are filled in.",
  "Row text",
);
export const leftoversApplyLabel = text(
  "applyLabel",
  "Apply",
  "Button that merges a leftover's changes into the workspace.",
  "Apply button",
);
export const leftoversDiscardLabel = text(
  "discardLabel",
  "Discard",
  "Button that drops a leftover's worktree and branch.",
  "Discard button",
);
export const leftoversFailed = text(
  "failed",
  "Not settled",
  "Prefix before the reason when the runtime refuses to apply or discard a leftover.",
  "Failure prefix",
);

export const LEFTOVERS_SETTINGS: readonly SettingDefinition[] = [
  leftoversEnabled,
  leftoversTitle,
  leftoversRow,
  leftoversApplyLabel,
  leftoversDiscardLabel,
  leftoversFailed,
];

export interface LeftoversConfig {
  readonly enabled: boolean;
  readonly title: string;
  readonly row: string;
  readonly applyLabel: string;
  readonly discardLabel: string;
  readonly failed: string;
}

type Get = <T>(definition: SettingDefinition<T>) => T;

export function leftoversConfig(get: Get): LeftoversConfig {
  return {
    enabled: get(leftoversEnabled),
    title: get(leftoversTitle),
    row: get(leftoversRow),
    applyLabel: get(leftoversApplyLabel),
    discardLabel: get(leftoversDiscardLabel),
    failed: get(leftoversFailed),
  };
}
