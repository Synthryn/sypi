import {
  boolSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
  type ReadSetting,
} from "../registry.ts";

const text = (key: string, value: string, description: string, label: string) =>
  textSetting({
    id: `leftovers.${key}`,
    default: value,
    empty: false,
    description,
    ui: { tab: "Labels", group: "Interrupted work", label },
  });

const leftoversEnabled = boolSetting({
  id: "leftovers.enabled",
  default: true,
  description:
    "Show a card for isolated child worktrees an interrupted runtime left with unsettled changes.",
  ui: { tab: "Appearance", group: "Interrupted work", label: "Show interrupted work" },
});
const leftoversTitle = sensitive(
  text(
    "title",
    "An interrupted run left isolated work with unsettled changes:",
    "Heading of the card listing the leftover isolated worktrees.",
    "Card heading",
  ),
);
const leftoversRow = sensitive(
  text(
    "row",
    "{branch} \u00b7 {count} files",
    "One leftover; {branch}, {count} (changed files) and {files} (their names) are filled in.",
    "Row text",
  ),
);
const leftoversApplyLabel = sensitive(
  text(
    "applyLabel",
    "Apply",
    "Button that merges a leftover's changes into the workspace.",
    "Apply button",
  ),
);
const leftoversApplyAllTitle = sensitive(
  text(
    "applyAllTitle",
    "Apply all interrupted isolated work?",
    "Title of the question /apply-leftovers asks; it lists each leftover with every changed file.",
    "Apply all title",
  ),
);
const leftoversDiscardLabel = text(
  "discardLabel",
  "Discard",
  "Button that drops a leftover's worktree and branch.",
  "Discard button",
);
const leftoversFailed = text(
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
  leftoversApplyAllTitle,
  leftoversFailed,
];

export interface LeftoversConfig {
  readonly enabled: boolean;
  readonly title: string;
  readonly row: string;
  readonly applyLabel: string;
  readonly discardLabel: string;
  readonly applyAllTitle: string;
  readonly failed: string;
}

export function leftoversConfig(get: ReadSetting): LeftoversConfig {
  return {
    enabled: get(leftoversEnabled),
    title: get(leftoversTitle),
    row: get(leftoversRow),
    applyLabel: get(leftoversApplyLabel),
    discardLabel: get(leftoversDiscardLabel),
    applyAllTitle: get(leftoversApplyAllTitle),
    failed: get(leftoversFailed),
  };
}
