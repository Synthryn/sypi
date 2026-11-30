import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Interface", group: "Home dashboard", label });

const section = (id: string, label: string, description: string) =>
  boolSetting({ id: `home.${id}`, default: true, description, ui: ui(label) });

const homeEnabled = section(
  "enabled",
  "Dashboard",
  "Show the home dashboard while a conversation has no messages; off keeps the plain welcome card.",
);
const sessions = section("sessions", "Recent sessions", "Show the recent sessions card.");
const pinned = section("pinned", "Pinned sessions", "Show the pinned sessions card.");
const actions = section("actions", "Quick actions", "Show the quick actions card.");
const workspace = section(
  "workspace",
  "Workspace",
  "Show the workspace card: git branch, changes and project type.",
);
const usage = section("usage", "Usage today", "Show today's usage summary when it is known.");
const tips = section("tips", "Tip", "Show a tip that changes each time the dashboard opens.");
const pluginCards = section(
  "pluginCards",
  "Plugin cards",
  "Show the cards installed packages place at the top of the home dashboard.",
);

const sessionCount = intSetting({
  id: "home.sessionCount",
  default: 4,
  min: 1,
  max: 12,
  description: "How many recent sessions the dashboard lists.",
  ui: ui("Recent sessions listed"),
});

const width = intSetting({
  id: "home.width",
  default: 112,
  min: 40,
  max: 240,
  description: "Widest the dashboard grows, in terminal columns.",
  ui: ui("Dashboard width"),
});

const stackBelow = intSetting({
  id: "home.stackBelow",
  default: 96,
  min: 20,
  max: 400,
  description: "Terminal width in columns below which the cards stack in one column.",
  ui: ui("Stack below"),
});

const quickActions = textSetting({
  id: "home.quickActions",
  default:
    "session.new:New session | session.switch:Open library | model.pick:Choose model | settings.open:Settings | theme.studio:Theme studio",
  empty: true,
  description:
    "Buttons on the quick actions card, separated by |: an action id, then : and a label (the action's title when left out).",
  ui: ui("Quick actions"),
});

const projectTypes = textSetting({
  id: "home.projectTypes",
  default:
    "package.json=Node | Cargo.toml=Rust | go.mod=Go | pyproject.toml=Python | requirements.txt=Python | Gemfile=Ruby | pom.xml=Java | build.gradle=Java | mix.exs=Elixir | Package.swift=Swift | CMakeLists.txt=C++ | composer.json=PHP | deno.json=Deno",
  empty: true,
  description:
    "Project types the workspace card detects, separated by |: a file name in the workspace, then = and the name shown. The first match wins.",
  ui: ui("Project types"),
});

const metaParts = textSetting({
  id: "home.metaParts",
  default: "workspace | messages | activity",
  empty: true,
  description:
    "What a session card says under its title, in order, separated by |: workspace, messages, activity.",
  ui: ui("Session details"),
});

const HOME_TEXT = textTable(
  "home",
  { tab: "Interface", group: "Home dashboard" },
  {
    subtitle: [
      "Pick up where you left off, or start something new.",
      "Subtitle",
      "Line under the heading while the dashboard is shown.",
    ],
    sessionsTitle: ["Recent sessions", "Recent sessions heading", "Heading of the recent card."],
    pinnedTitle: ["Pinned", "Pinned heading", "Heading of the pinned sessions card."],
    actionsTitle: ["Quick actions", "Actions heading", "Heading of the quick actions card."],
    workspaceTitle: ["Workspace", "Workspace heading", "Heading of the workspace card."],
    usageTitle: ["Today", "Usage heading", "Heading of the usage card."],
    tipsTitle: ["Tip", "Tip heading", "Heading of the tip card."],
    nextTip: ["Next tip", "Next-tip button", "Button that shows another tip; empty hides it."],
    untitled: ["Untitled session", "Untitled session", "Title of a session nobody named."],
    noSessions: [
      "No earlier sessions yet. Your conversations will show up here.",
      "No sessions text",
      "Shown on the recent card when there is nothing to resume.",
    ],
    sessionsFailed: [
      "Could not list sessions: {reason}",
      "Sessions failure text",
      "Shown on the recent card when the session list could not be read; {reason} is the cause.",
    ],
    loading: ["Loading…", "Loading text", "Shown on a card while its data is being read."],
    messages: [
      "{count} messages",
      "Message count",
      "How a session's message count reads; {count}.",
    ],
    agoNow: ["just now", "Just now", "How an activity under a minute ago reads."],
    agoMinutes: ["{count}m ago", "Minutes ago", "How an activity minutes ago reads; {count}."],
    agoHours: ["{count}h ago", "Hours ago", "How an activity hours ago reads; {count}."],
    agoDays: ["{count}d ago", "Days ago", "How an activity days ago reads; {count}."],
    branch: ["{branch}", "Branch", "The git branch; {branch}."],
    clean: ["clean", "Clean tree", "Shown when the working tree has no changes."],
    dirty: ["{count} changed", "Dirty tree", "Shown when files changed; {count}."],
    noRepo: ["not a git repository", "No repository", "Shown when the workspace is not in git."],
    project: ["{type} project", "Project type", "The detected project type; {type}."],
    usageSummary: [
      "{requests} requests · {tokens} tokens · {cost}",
      "Usage summary",
      "Today's usage; {requests}, {tokens}, {cost}.",
    ],
    noUsage: [
      "Nothing used yet today.",
      "No usage text",
      "Shown on the usage card before any request today.",
    ],
  },
);

export const HOME_SETTINGS: readonly SettingDefinition[] = [
  homeEnabled,
  sessions,
  pinned,
  actions,
  workspace,
  usage,
  tips,
  pluginCards,
  sessionCount,
  width,
  stackBelow,
  quickActions,
  projectTypes,
  metaParts,
  ...Object.values(HOME_TEXT),
] as SettingDefinition[];

const list = (text: string): readonly string[] =>
  text
    .split("|")
    .map((part) => part.trim())
    .filter((part) => part !== "");

const pairs = (text: string, separator: string): readonly (readonly [string, string])[] =>
  list(text).map((entry) => {
    const at = entry.indexOf(separator);
    return at < 0
      ? ([entry, ""] as const)
      : ([entry.slice(0, at).trim(), entry.slice(at + 1).trim()] as const);
  });

export interface HomeConfig {
  readonly enabled: boolean;
  /** Which cards show. */
  readonly show: {
    readonly sessions: boolean;
    readonly pinned: boolean;
    readonly actions: boolean;
    readonly workspace: boolean;
    readonly usage: boolean;
    readonly tips: boolean;
    readonly pluginCards: boolean;
  };
  readonly sessionCount: number;
  readonly width: number;
  readonly stackBelow: number;
  /** Action id and label (empty: the action's own title). */
  readonly quickActions: readonly (readonly [id: string, label: string])[];
  /** File name and the project type it shows. */
  readonly projectTypes: readonly (readonly [file: string, type: string])[];
  readonly metaParts: readonly string[];
  readonly text: Readonly<Record<keyof typeof HOME_TEXT, string>>;
}

export function homeConfig(get: <T>(definition: SettingDefinition<T>) => T): HomeConfig {
  return {
    enabled: get(homeEnabled),
    show: {
      sessions: get(sessions),
      pinned: get(pinned),
      actions: get(actions),
      workspace: get(workspace),
      usage: get(usage),
      tips: get(tips),
      pluginCards: get(pluginCards),
    },
    sessionCount: get(sessionCount),
    width: get(width),
    stackBelow: get(stackBelow),
    quickActions: pairs(get(quickActions), ":"),
    projectTypes: pairs(get(projectTypes), "="),
    metaParts: list(get(metaParts)),
    text: textValues(HOME_TEXT, get),
  };
}
