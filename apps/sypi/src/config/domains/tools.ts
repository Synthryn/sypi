import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

/** The card families; every tool name maps to one of them. */
export const TOOL_KINDS = [
  "read",
  "search",
  "edit",
  "write",
  "bash",
  "mcp",
  "web",
  "skill",
  "har",
  "plugin",
  "wait",
  "ask",
  "other",
] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

const WORD: Record<ToolKind, string> = {
  read: "Read",
  search: "Search",
  edit: "Edit",
  write: "Write",
  bash: "Command",
  mcp: "MCP",
  web: "Web",
  skill: "Skill",
  har: "HAR",
  plugin: "Plugin",
  wait: "Wait",
  ask: "Ask",
  other: "Other tool",
};
const START_OPEN: ReadonlySet<ToolKind> = new Set(["edit", "bash", "wait", "ask"]);
const ui = (group: string, label: string) => ({ tab: "Appearance", group, label });
const cap = (kind: ToolKind): string => kind.charAt(0).toUpperCase() + kind.slice(1);

const perKind = <T>(make: (kind: ToolKind) => SettingDefinition<T>) =>
  Object.fromEntries(TOOL_KINDS.map((kind) => [kind, make(kind)])) as Record<
    ToolKind,
    SettingDefinition<T>
  >;

const collapsed = perKind((kind) =>
  boolSetting({
    id: `tools.collapsed${cap(kind)}`,
    default: !START_OPEN.has(kind),
    description: `${WORD[kind]} cards start collapsed to their header line.`,
    ui: ui("Tool cards", `Collapse ${WORD[kind].toLowerCase()} cards`),
  }),
);
const titles = perKind((kind) =>
  textSetting({
    id: `tools.title${cap(kind)}`,
    default: kind === "other" ? "" : kind,
    empty: true,
    description: `Title of a ${WORD[kind].toLowerCase()} card; empty shows the tool's own name.`,
    ui: { tab: "Text", group: "Tool cards", label: `${WORD[kind]} title` },
  }),
);
const icons = perKind((kind) =>
  textSetting({
    id: `tools.icon${cap(kind)}`,
    default: "",
    empty: true,
    description: `Marker of a ${WORD[kind].toLowerCase()} card, drawn before its title; empty shows none.`,
    ui: ui("Tool cards", `${WORD[kind]} icon`),
  }),
);

export const toolsBodyRows = intSetting({
  id: "tools.bodyRows",
  default: 12,
  min: 1,
  max: 500,
  description: "Most rows of a tool card body before 'show more'.",
  ui: ui("Tool cards", "Body rows"),
});
export const toolsDiffMode = choiceSetting({
  id: "tools.diffMode",
  default: "unified",
  options: ["unified", "split"] as const,
  description:
    "How edit cards draw a change: one column, or old and new side by side when wide enough.",
  ui: ui("Tool cards", "Diff layout"),
});
export const toolsDiffContext = intSetting({
  id: "tools.diffContext",
  default: 3,
  min: 0,
  max: 50,
  description: "Unchanged lines kept around each change in an edit card; longer runs fold.",
  ui: ui("Tool cards", "Diff context lines"),
});
export const toolsShowElapsed = boolSetting({
  id: "tools.showElapsed",
  default: true,
  description: "Show how long each tool call took.",
  ui: ui("Tool cards", "Show elapsed time"),
});
export const toolsOpenGlyph = textSetting({
  id: "tools.openGlyph",
  default: "\u25be",
  empty: true,
  description: "Marker of an expanded tool card.",
  ui: ui("Tool cards", "Open marker"),
});
export const toolsClosedGlyph = textSetting({
  id: "tools.closedGlyph",
  default: "\u25b8",
  empty: true,
  description: "Marker of a collapsed tool card.",
  ui: ui("Tool cards", "Closed marker"),
});
export const toolsSpinnerFrames = textSetting({
  id: "tools.spinnerFrames",
  default: "\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f",
  description: "Characters a running tool cycles through, one per frame.",
  ui: ui("Tool cards", "Spinner frames"),
});
export const toolsSpinnerMs = intSetting({
  id: "tools.spinnerMs",
  default: 100,
  min: 40,
  max: 2000,
  description: "Milliseconds per spinner frame.",
  ui: ui("Tool cards", "Spinner speed"),
});
export const toolsMoreLabel = textSetting({
  id: "tools.moreLabel",
  default: "show {n} more rows",
  description: "Button under a truncated body; {n} is the number of hidden rows.",
  ui: { tab: "Text", group: "Tool cards", label: "Show more" },
});
export const toolsLessLabel = textSetting({
  id: "tools.lessLabel",
  default: "show less",
  description: "Button that shortens a fully shown body again.",
  ui: { tab: "Text", group: "Tool cards", label: "Show less" },
});
export const toolsExitLabel = textSetting({
  id: "tools.exitLabel",
  default: "exit {code}",
  description: "Exit status of a command; {code} is its exit code.",
  ui: { tab: "Text", group: "Tool cards", label: "Exit status" },
});

const label = (key: string, value: string, name: string, description: string) =>
  textSetting({
    id: `tools.${key}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Text", group: "Tool cards", label: name },
  });
export const toolsJobButton = label(
  "jobButton",
  "Open in Jobs",
  "Open job button",
  "Button on a background command's card that opens its job in the Jobs viewer.",
);
export const toolsWaitPending = label(
  "waitPending",
  "waiting for jobs",
  "Wait in progress",
  "Summary of a wait that has not returned yet.",
);
export const toolsWaitOne = label(
  "waitOne",
  "1 job",
  "Wait summary, one job",
  "Summary of a wait that reported one job.",
);
export const toolsWaitMany = label(
  "waitMany",
  "{n} jobs",
  "Wait summary, jobs",
  "Summary of a wait that reported several jobs; {n} is their number.",
);
export const toolsWaitTimedOut = label(
  "waitTimedOut",
  "timed out",
  "Wait timed out",
  "Added to the summary of a wait that gave up before its jobs ended.",
);
export const toolsAskPending = label(
  "askPending",
  "waiting for an answer",
  "Question pending",
  "Chip of a question the person has not answered yet.",
);
export const toolsAskSkipped = label(
  "askSkipped",
  "skipped",
  "Question skipped",
  "Chip of a question the person skipped.",
);
export const toolsAskTimedOut = label(
  "askTimedOut",
  "timed out",
  "Question timed out",
  "Chip of a question that answered itself when its time ran out.",
);

export const toolsSummaryKeys = textSetting({
  id: "tools.summaryKeys",
  default: "path, file, query, pattern, command, url, host, name, id, title",
  empty: true,
  description:
    "Arguments (comma separated, first match wins) a package or other tool's collapsed card names; the full arguments show once when it opens.",
  ui: ui("Tool cards", "Card summary arguments"),
});
export const toolsPluginNamed = boolSetting({
  id: "tools.pluginNamed",
  default: true,
  description:
    "Title a package's tool card with the package's own name instead of the Plugin title.",
  ui: ui("Tool cards", "Name package cards after the package"),
});
export const toolsPluginParallel = label(
  "pluginParallel",
  "Running {n} agents in parallel",
  "Agents started together",
  "What a package's card says when it starts several agents at once; {n} is their number.",
);
export const toolsPluginDetails = label(
  "pluginDetails",
  "Details",
  "Package details button",
  "Button on a package's card that shows its limits and guidance.",
);
export const toolsPluginToolTitle = label(
  "pluginToolTitle",
  "{package} \u00b7 {tool}",
  "Package tool card title",
  "Title of an installed package's tool card; {package} is the package's display name, {tool} the tool's own title.",
);
export const toolsArgumentsShow = label(
  "argumentsShow",
  "Show arguments",
  "Show arguments button",
  "Button that shows the call's raw arguments under a card that already draws them in words.",
);
export const toolsArgumentsHide = label(
  "argumentsHide",
  "Hide arguments",
  "Hide arguments button",
  "Button that hides the raw arguments again.",
);
export const toolsCommandTruncated = label(
  "commandTruncated",
  "output truncated",
  "Command output cut",
  "Note under a package command's output that was cut short.",
);
export const toolsCommandTimedOut = label(
  "commandTimedOut",
  "timed out",
  "Command timed out",
  "Chip on a package command's card when it ran out of time.",
);
export const toolsCommandSignal = label(
  "commandSignal",
  "signal {signal}",
  "Command signal",
  "Chip on a package command's card when a signal ended it; {signal} is its name.",
);
export const toolsCommandRefused = label(
  "commandRefused",
  "refused",
  "Command refused",
  "Chip on a package command's card when the package refused to run it.",
);

export const TOOLS_SETTINGS = [
  ...Object.values(collapsed),
  ...Object.values(titles),
  ...Object.values(icons),
  toolsBodyRows,
  toolsDiffMode,
  toolsDiffContext,
  toolsShowElapsed,
  toolsOpenGlyph,
  toolsClosedGlyph,
  toolsSpinnerFrames,
  toolsSpinnerMs,
  toolsMoreLabel,
  toolsLessLabel,
  toolsExitLabel,
  toolsJobButton,
  toolsWaitPending,
  toolsWaitOne,
  toolsWaitMany,
  toolsWaitTimedOut,
  toolsAskPending,
  toolsAskSkipped,
  toolsAskTimedOut,
  toolsSummaryKeys,
  toolsPluginNamed,
  toolsPluginParallel,
  toolsPluginDetails,
  toolsPluginToolTitle,
  toolsArgumentsShow,
  toolsArgumentsHide,
  toolsCommandTruncated,
  toolsCommandTimedOut,
  toolsCommandSignal,
  toolsCommandRefused,
] as const;

export interface ToolsConfig {
  readonly collapsed: Readonly<Record<ToolKind, boolean>>;
  readonly titles: Readonly<Record<ToolKind, string>>;
  readonly icons: Readonly<Record<ToolKind, string>>;
  readonly bodyRows: number;
  readonly diffMode: "unified" | "split";
  readonly diffContext: number;
  readonly showElapsed: boolean;
  readonly openGlyph: string;
  readonly closedGlyph: string;
  readonly spinnerFrames: string;
  readonly spinnerMs: number;
  readonly moreLabel: string;
  readonly lessLabel: string;
  readonly exitLabel: string;
  readonly jobButton: string;
  readonly waitPending: string;
  readonly waitOne: string;
  readonly waitMany: string;
  readonly waitTimedOut: string;
  readonly askPending: string;
  readonly askSkipped: string;
  readonly askTimedOut: string;
  readonly summaryKeys: string;
  readonly pluginNamed: boolean;
  readonly pluginParallel: string;
  readonly pluginDetails: string;
  readonly pluginToolTitle: string;
  readonly argumentsShow: string;
  readonly argumentsHide: string;
  readonly commandTruncated: string;
  readonly commandTimedOut: string;
  readonly commandSignal: string;
  readonly commandRefused: string;
}

export function toolsConfig(get: <T>(definition: SettingDefinition<T>) => T): ToolsConfig {
  const read = <T>(table: Record<ToolKind, SettingDefinition<T>>) =>
    Object.fromEntries(TOOL_KINDS.map((kind) => [kind, get(table[kind])])) as Record<ToolKind, T>;
  return {
    collapsed: read(collapsed),
    titles: read(titles),
    icons: read(icons),
    bodyRows: get(toolsBodyRows),
    diffMode: get(toolsDiffMode),
    diffContext: get(toolsDiffContext),
    showElapsed: get(toolsShowElapsed),
    openGlyph: get(toolsOpenGlyph),
    closedGlyph: get(toolsClosedGlyph),
    spinnerFrames: get(toolsSpinnerFrames),
    spinnerMs: get(toolsSpinnerMs),
    moreLabel: get(toolsMoreLabel),
    lessLabel: get(toolsLessLabel),
    exitLabel: get(toolsExitLabel),
    jobButton: get(toolsJobButton),
    waitPending: get(toolsWaitPending),
    waitOne: get(toolsWaitOne),
    waitMany: get(toolsWaitMany),
    waitTimedOut: get(toolsWaitTimedOut),
    askPending: get(toolsAskPending),
    askSkipped: get(toolsAskSkipped),
    askTimedOut: get(toolsAskTimedOut),
    summaryKeys: get(toolsSummaryKeys),
    pluginNamed: get(toolsPluginNamed),
    pluginParallel: get(toolsPluginParallel),
    pluginDetails: get(toolsPluginDetails),
    pluginToolTitle: get(toolsPluginToolTitle),
    argumentsShow: get(toolsArgumentsShow),
    argumentsHide: get(toolsArgumentsHide),
    commandTruncated: get(toolsCommandTruncated),
    commandTimedOut: get(toolsCommandTimedOut),
    commandSignal: get(toolsCommandSignal),
    commandRefused: get(toolsCommandRefused),
  };
}
