import {
  boolSetting,
  choiceSetting,
  intSetting,
  objectSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import { isRecord } from "../files.ts";
import {
  SUBAGENT_WORK_SETTINGS,
  subagentsAutoApply,
  subagentsBranchPrefix,
  subagentsIsolation,
  subagentsMaxRuntime,
  subagentsWorktreeBase,
  subagentsWorktreeOnExit,
} from "./subagent-work.ts";
import {
  SUBAGENT_HUB_SETTINGS,
  subagentHubConfig,
  type SubagentHubConfig,
} from "./subagent-hub.ts";
import {
  SUBAGENT_DELEGATION_SETTINGS,
  delegationConfig,
  type DelegationConfig,
} from "./subagent-delegation.ts";
import { TODO_COLORS, type TodoColor } from "./todos.ts";

const SUBAGENT_STATES = [
  "queued",
  "running",
  "stopping",
  "completed",
  "failed",
  "stopped",
  "unknown",
] as const;
export type SubagentState = (typeof SUBAGENT_STATES)[number];

const FALLBACK_REASONS = ["unavailable", "provider-error", "rate-limit"] as const;
export type FallbackReason = (typeof FALLBACK_REASONS)[number];

const OUTCOME_STATES = ["completed", "failed", "stopped", "unknown"] as const;
const OUTCOME_TEXT: Record<(typeof OUTCOME_STATES)[number], string> = {
  completed: "done",
  failed: "failed",
  stopped: "stopped",
  unknown: "unknown",
};

/** One model a role may fall back to, by the runtime's references. */
export interface FallbackModel {
  readonly credential: string;
  readonly model: string;
}

const GLYPHS: Record<SubagentState, string> = {
  queued: "\u25cb",
  running: "\u25c6",
  stopping: "\u25c7",
  completed: "\u25cf",
  failed: "\u2715",
  stopped: "\u25a0",
  unknown: "?",
};
const COLORS: Record<SubagentState, TodoColor> = {
  queued: "subtle",
  running: "accent",
  stopping: "warning",
  completed: "success",
  failed: "danger",
  stopped: "subtle",
  unknown: "warning",
};
const REASON_TEXT: Record<FallbackReason, string> = {
  unavailable: "not available",
  "provider-error": "provider error",
  "rate-limit": "rate limited",
};

const ui = (group: string, label: string) => ({ tab: "Agents", group, label });
const cap = (word: string) => word.slice(0, 1).toUpperCase() + word.slice(1);
const camel = (word: string) => word.replace(/-(\w)/gu, (_all, c: string) => c.toUpperCase());
const text = (key: string, value: string, label: string, description: string, group = "Text") =>
  textSetting({
    id: `subagents.${key}`,
    default: value,
    empty: true,
    description,
    ui: ui(group, label),
  });
const forEach = <K extends string, V>(keys: readonly K[], make: (key: K) => V) =>
  Object.fromEntries(keys.map((key) => [key, make(key)])) as Record<K, V>;

const subagentsEnabled = boolSetting({
  id: "subagents.enabled",
  default: true,
  description: "Show the agents tray and its status segment.",
  ui: ui("Tray", "Show agents"),
});
const subagentsMaxRows = intSetting({
  id: "subagents.maxRows",
  default: 6,
  min: 1,
  max: 50,
  description: "Agents the tray lists before it summarises the rest.",
  ui: ui("Tray", "Rows"),
});
const subagentsHideFinished = intSetting({
  id: "subagents.hideFinishedSeconds",
  default: 120,
  min: 0,
  max: 86400,
  description: "Seconds a finished agent stays in the tray; 0 keeps it until the session ends.",
  ui: ui("Tray", "Keep finished for (s)"),
});
const subagentsShowModel = boolSetting({
  id: "subagents.showModel",
  default: true,
  description: "Show the model that serves each agent.",
  ui: ui("Tray", "Show model"),
});
const subagentsShowIntent = boolSetting({
  id: "subagents.showIntent",
  default: true,
  description: "Show what each running agent says it is doing.",
  ui: ui("Tray", "Show intent"),
});
export const subagentsTickMs = intSetting({
  id: "subagents.tickMs",
  default: 1000,
  min: 100,
  max: 60000,
  description: "Milliseconds between redraws of the running time of active agents.",
  ui: ui("Tray", "Elapsed redraw (ms)"),
});
const subagentsViewMessages = intSetting({
  id: "subagents.viewMessages",
  default: 40,
  min: 1,
  max: 200,
  description: "Newest messages of an agent its live view shows (it scrolls).",
  ui: ui("Viewer", "Messages shown"),
});
export const subagentsParallel = intSetting({
  id: "subagents.parallel",
  default: 4,
  min: 1,
  max: 16,
  description: "Agents that run at once; a call that starts more queues the rest.",
  ui: ui("Pool", "Parallel agents"),
});
export const subagentsShowElapsed = boolSetting({
  id: "subagents.showElapsed",
  default: true,
  description: "Show how long each agent has run.",
  ui: ui("Tray", "Show elapsed time"),
});
const subagentsTitle = text("title", "Agents", "Title", "Heading of the tray.", "Tray");
const subagentsIsolatedLabel = text(
  "isolatedLabel",
  "worktree",
  "Isolated tag",
  "Tag on an agent that works in its own git worktree; empty hides it.",
  "Tray",
);
const subagentsSegmentLabel = text(
  "segmentLabel",
  "agents",
  "Segment label",
  "Word the agents status segment starts with.",
);
const subagentsSegmentFormat = text(
  "segmentFormat",
  "{label} {active}/{total}",
  "Segment format",
  "Agents segment; {label}, {active} (queued, running or stopping) and {total} are replaced.",
);
const subagentsViewTitle = text("viewTitle", "Agent", "Viewer title", "Heading of an open agent.");
const subagentsListLabel = text(
  "listLabel",
  "All agents",
  "List button",
  "Button that opens the list of every agent.",
);
const subagentsStopLabel = text("stopLabel", "Stop", "Stop button", "Button that stops one agent.");
const subagentsCloseLabel = text(
  "closeLabel",
  "Close",
  "Close button",
  "Button that closes the viewer.",
);
const subagentsServedBy = text(
  "servedBy",
  "served by",
  "Served by",
  "Words in front of the model that served an agent.",
);
const subagentsFellBack = text(
  "fellBack",
  "fell back from",
  "Fell back from",
  "Words in front of the models an agent passed over, with their reasons.",
);
const subagentsEmptyView = text(
  "emptyView",
  "No output yet.",
  "Empty viewer",
  "Shown while an agent has produced nothing to show.",
);

const subagentsNoAgents = text(
  "noAgents",
  "No agents yet.",
  "Empty agent list",
  "Shown in the list of agents while the session has none.",
);

const subagentsGlyphs = forEach(SUBAGENT_STATES, (state) =>
  text(
    `glyph${cap(state)}`,
    GLYPHS[state],
    `Glyph: ${state}`,
    `Marker of an agent that is ${state}.`,
    "Glyphs",
  ),
);
const subagentsColors = forEach(SUBAGENT_STATES, (state) =>
  choiceSetting({
    id: `subagents.color${cap(state)}`,
    default: COLORS[state],
    options: TODO_COLORS,
    description: `Theme colour of an agent that is ${state}.`,
    ui: ui("Colours", `Colour: ${state}`),
  }),
);
const subagentsOutcomes = forEach(OUTCOME_STATES, (state) =>
  text(
    `outcome${cap(state)}`,
    OUTCOME_TEXT[state],
    `Outcome: ${state}`,
    `Word on the row of a finished agent whose state is ${state}.`,
    "Outcomes",
  ),
);
const subagentsReasons = forEach(FALLBACK_REASONS, (reason) =>
  text(
    `reason${cap(camel(reason))}`,
    REASON_TEXT[reason],
    `Reason: ${reason}`,
    `Words for a model passed over with reason ${reason}.`,
  ),
);

/** Role id to its ordered fallback models, e.g. `review = [{ credential = "work", model = "small" }]`. */
export const subagentsFallbacks = sensitive(
  objectSetting<Readonly<Record<string, readonly FallbackModel[]>>>({
    id: "subagents.fallbacks",
    default: {},
    description:
      "Models an agent role falls back to, in order, when its own model errors or is rate limited. Key: role id; value: a list of { credential, model } runtime references.",
    ui: ui("Fallbacks", "Fallback chains"),
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table of role id to a list of models" };
      const chains: Record<string, readonly FallbackModel[]> = {};
      for (const [role, chain] of Object.entries(value)) {
        if (!Array.isArray(chain) || chain.length > 8) {
          return { error: `${role}: must be a list of at most 8 models` };
        }
        const models: FallbackModel[] = [];
        for (const step of chain) {
          const credential = isRecord(step) ? step["credential"] : undefined;
          const model = isRecord(step) ? step["model"] : undefined;
          if (
            typeof credential !== "string" ||
            credential === "" ||
            typeof model !== "string" ||
            model === ""
          ) {
            return { error: `${role}: each model needs a credential and a model` };
          }
          models.push({ credential, model });
        }
        chains[role] = models;
      }
      return { value: chains };
    },
  }),
);

export const SUBAGENTS_SETTINGS = [
  subagentsEnabled,
  subagentsMaxRows,
  subagentsHideFinished,
  subagentsShowModel,
  subagentsShowIntent,
  subagentsShowElapsed,
  subagentsTitle,
  subagentsIsolatedLabel,
  subagentsParallel,
  ...SUBAGENT_WORK_SETTINGS,
  ...SUBAGENT_HUB_SETTINGS,
  ...SUBAGENT_DELEGATION_SETTINGS,
  subagentsSegmentLabel,
  subagentsSegmentFormat,
  subagentsViewTitle,
  subagentsListLabel,
  subagentsStopLabel,
  subagentsCloseLabel,
  subagentsServedBy,
  subagentsFellBack,
  subagentsEmptyView,
  subagentsNoAgents,
  ...Object.values(subagentsGlyphs),
  ...Object.values(subagentsColors),
  ...Object.values(subagentsOutcomes),
  ...Object.values(subagentsReasons),
  subagentsFallbacks,
  subagentsTickMs,
  subagentsViewMessages,
] as const;

export interface SubagentsConfig {
  readonly enabled: boolean;
  readonly title: string;
  readonly maxRows: number;
  readonly parallel: number;
  readonly isolation: boolean;
  readonly autoApply: boolean;
  readonly maxRuntimeSeconds: number;
  readonly worktreeBase: string;
  readonly branchPrefix: string;
  readonly worktreeOnExit: "settled-removed" | "keep-all";
  readonly isolatedLabel: string;
  readonly hideFinishedSeconds: number;
  readonly showModel: boolean;
  readonly showIntent: boolean;
  readonly showElapsed: boolean;
  readonly segmentLabel: string;
  readonly segmentFormat: string;
  readonly viewTitle: string;
  readonly listLabel: string;
  readonly stopLabel: string;
  readonly closeLabel: string;
  readonly servedBy: string;
  readonly fellBack: string;
  readonly emptyView: string;
  readonly noAgents: string;
  readonly glyphs: Readonly<Record<SubagentState, string>>;
  readonly colors: Readonly<Record<SubagentState, TodoColor>>;
  readonly outcomes: Readonly<Record<(typeof OUTCOME_STATES)[number], string>>;
  readonly reasons: Readonly<Record<FallbackReason, string>>;
  readonly fallbacks: Readonly<Record<string, readonly FallbackModel[]>>;
  readonly spawn: DelegationConfig;
  readonly tickMs: number;
  readonly viewMessages: number;
  readonly hub: SubagentHubConfig;
}

export function subagentsConfig(get: <T>(definition: SettingDefinition<T>) => T): SubagentsConfig {
  const pick = <K extends string, V>(table: Record<K, SettingDefinition<V>>, keys: readonly K[]) =>
    forEach(keys, (key) => get(table[key]));
  return {
    enabled: get(subagentsEnabled),
    title: get(subagentsTitle),
    maxRows: get(subagentsMaxRows),
    parallel: get(subagentsParallel),
    isolation: get(subagentsIsolation),
    autoApply: get(subagentsAutoApply),
    maxRuntimeSeconds: get(subagentsMaxRuntime),
    worktreeBase: get(subagentsWorktreeBase),
    branchPrefix: get(subagentsBranchPrefix),
    worktreeOnExit: get(subagentsWorktreeOnExit),
    isolatedLabel: get(subagentsIsolatedLabel),
    hideFinishedSeconds: get(subagentsHideFinished),
    showModel: get(subagentsShowModel),
    showIntent: get(subagentsShowIntent),
    showElapsed: get(subagentsShowElapsed),
    segmentLabel: get(subagentsSegmentLabel),
    segmentFormat: get(subagentsSegmentFormat),
    viewTitle: get(subagentsViewTitle),
    listLabel: get(subagentsListLabel),
    stopLabel: get(subagentsStopLabel),
    closeLabel: get(subagentsCloseLabel),
    servedBy: get(subagentsServedBy),
    fellBack: get(subagentsFellBack),
    emptyView: get(subagentsEmptyView),
    noAgents: get(subagentsNoAgents),
    glyphs: pick(subagentsGlyphs, SUBAGENT_STATES),
    colors: pick(subagentsColors, SUBAGENT_STATES),
    outcomes: pick(subagentsOutcomes, OUTCOME_STATES),
    reasons: pick(subagentsReasons, FALLBACK_REASONS),
    fallbacks: get(subagentsFallbacks),
    spawn: delegationConfig(get),
    tickMs: get(subagentsTickMs),
    viewMessages: get(subagentsViewMessages),
    hub: subagentHubConfig(get),
  };
}
