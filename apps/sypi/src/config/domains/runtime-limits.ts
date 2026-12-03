import {
  boolSetting,
  choiceSetting,
  intSetting,
  objectSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { isRecord } from "../files.ts";
import { commandSafetyTuning } from "./command-safety.ts";
import { networkProxyTuning } from "./network-proxy.ts";
import { deniedPathsTuning } from "./denied-paths.ts";
import {
  jobsAutoBackground,
  jobsAutoDeliver,
  jobsStopWithRun,
  jobsWatchInterval,
  jobsWatchMaxLines,
} from "./jobs.ts";
import { turnGuardTuning } from "./turn-guards.ts";
import { toolsTuning } from "./core-tools.ts";
import { promptKnobsTuning } from "./prompt-knobs.ts";

const knob = { tab: "Runtime", scopes: ["global"], hot: false } as const;
const RESTART = " Read when the runtime starts.";
const limit = (
  key: string,
  value: number,
  [min, max]: readonly [number, number],
  group: string,
  title: string,
  description: string,
) =>
  intSetting({
    id: `runtime.${key}`,
    default: value,
    min,
    max,
    description: description + RESTART,
    ui: { tab: knob.tab, group, label: title },
    scopes: knob.scopes,
    hot: knob.hot,
  });
const toggle = (key: string, group: string, title: string, description: string) =>
  boolSetting({
    id: `runtime.${key}`,
    default: true,
    description: description + RESTART,
    ui: { tab: knob.tab, group, label: title },
    scopes: knob.scopes,
    hot: knob.hot,
  });
const list = (
  key: string,
  value: string,
  pattern: RegExp,
  expect: string,
  group: string,
  title: string,
  description: string,
) =>
  sensitive(
    textSetting({
      id: `runtime.${key}`,
      default: value,
      empty: true,
      pattern,
      expect,
      description: description + RESTART,
      ui: { tab: knob.tab, group, label: title },
      scopes: knob.scopes,
      hot: knob.hot,
    }),
  );

const commandOutputBytes = limit(
  "commandOutputBytes",
  32768,
  [4096, 1048576],
  "Commands",
  "Command output kept (bytes)",
  "Bytes of each of a command's output streams (standard output and standard error) the agent receives; more is cut and marked truncated.",
);
const commandTimeoutSeconds = sensitive(
  limit(
    "commandTimeoutSeconds",
    30,
    [1, 300],
    "Commands",
    "Command time limit (s)",
    "Seconds a command may run before it is stopped.",
  ),
);
const NAMES = "[A-Za-z_][A-Za-z0-9_]*";
const commandEnvPass = list(
  "commandEnvPass",
  "",
  new RegExp(
    `^(?!.*(?:KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE))(?!(?:[^,]*,){64})${NAMES}(?:,${NAMES})*$`,
    "iu",
  ),
  "a comma-separated list of at most 64 variable names that do not look like credentials",
  "Commands",
  "Variables commands inherit",
  "Names of SyPi's own environment variables (such as PATH or HOME) that commands the agent runs start with; commands otherwise start with none. Names containing KEY, TOKEN, SECRET, PASSWORD, CREDENTIAL, AUTH or COOKIE are refused. The variables are not part of what an approval shows.",
);
const backgroundCommands = sensitive(
  toggle(
    "backgroundCommands",
    "Commands",
    "Background commands",
    "Let the agent start commands that keep running while it works, and wait for them. Off removes background mode and the wait tool.",
  ),
);
const maxRunningJobs = sensitive(
  limit(
    "maxRunningJobs",
    8,
    [1, 64],
    "Commands",
    "Background commands at once",
    "Background commands that may run at once; the agent is refused another until one ends.",
  ),
);
const jobOutputBytes = limit(
  "jobOutputBytes",
  1048576,
  [4096, 8388608],
  "Commands",
  "Background output kept (bytes)",
  "Bytes of output kept per background command; the oldest bytes leave first.",
);
const jobDeadlineMinutes = sensitive(
  limit(
    "jobDeadlineMinutes",
    60,
    [1, 1440],
    "Commands",
    "Background time limit (min)",
    "Minutes a background command may run before it is stopped.",
  ),
);
const waitDefaultSeconds = limit(
  "waitDefaultSeconds",
  60,
  [1, 3600],
  "Commands",
  "Wait default (s)",
  "Seconds the wait tool waits when the agent names no time; never above the wait limit.",
);
const waitMaxSeconds = limit(
  "waitMaxSeconds",
  600,
  [10, 3600],
  "Commands",
  "Wait limit (s)",
  "Longest wait the agent may ask the wait tool for.",
);
const readMaxBytes = limit(
  "readMaxBytes",
  65536,
  [4096, 262144],
  "Tools",
  "File window (bytes)",
  "Largest slice of a file one read returns, and the largest file the agent may edit.",
);
const searchExcludes = list(
  "searchExcludes",
  ".git,.hg,.svn,node_modules",
  /^[^,/\\][^,\\]*(,[^,/\\][^,\\]*)*$/u,
  "a comma-separated list of relative file or directory names",
  "Tools",
  "Directories search skips",
  "Files and directories every workspace search leaves out, by name at any depth or relative path; the agent can add more per search. Emptying it lets search read version-control data.",
);
const TOOLS = "read|search|workspace_search|glob|edit|write|command|todo|wait";
const withholdTools = sensitive(
  textSetting({
    id: "runtime.withholdTools",
    default: "",
    empty: true,
    pattern: new RegExp(`^(?:${TOOLS})(?:,(?:${TOOLS}))*$`, "u"),
    expect: `a comma-separated list of tools: ${TOOLS.split("|").join(", ")}`,
    description: `Tools the agent is never offered, whatever it is allowed; hiding command also hides wait.${RESTART}`,
    ui: { tab: knob.tab, group: "Tools", label: "Tools withheld" },
    scopes: knob.scopes,
    hot: knob.hot,
  }),
);
const toolIntent = sensitive(
  toggle(
    "toolIntent",
    "Tools",
    "Tool intent sentence",
    "Let the agent add a short sentence on why it calls a tool, shown with the call.",
  ),
);
const DESCRIBABLE = [
  "read",
  "edit",
  "write",
  "search",
  "workspace_search",
  "command",
  "read_skill_resource",
];
const toolDescriptionOverrides = sensitive(
  objectSetting<Record<string, string>>({
    id: "runtime.toolDescriptionOverrides",
    default: {},
    description: `Replaces what the model is told a tool does, by tool name (${DESCRIBABLE.join(", ")}), up to 4096 characters each. A description that contains your credential is refused.${RESTART}`,
    ui: { tab: knob.tab, group: "Tools", label: "Tool descriptions" },
    scopes: knob.scopes,
    hot: knob.hot,
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table of tool name to description" };
      const table: Record<string, string> = {};
      for (const [name, text] of Object.entries(value)) {
        if (!DESCRIBABLE.includes(name))
          return { error: `${name}: not a tool whose description can change` };
        if (
          typeof text !== "string" ||
          text.trim() === "" ||
          text.length > 4096 ||
          text.includes("\0")
        )
          return { error: `${name}: must be 1 to 4096 characters of text` };
        table[name] = text;
      }
      return { value: table };
    },
  }),
);
const originalStreamBytes = limit(
  "originalStreamBytes",
  65536,
  [8192, 1048576],
  "Tools",
  "Stored command output (bytes)",
  "Bytes of each command output stream kept as its stored original; later bytes are not recoverable.",
);
const originalRetentionDays = sensitive(
  limit(
    "originalRetentionDays",
    7,
    [1, 365],
    "Tools",
    "Originals kept (days)",
    "Days stored originals of command output and edits are kept before the first time a client saves its own retention; that saved value then wins.",
  ),
);

const reviewerProvider = sensitive(
  choiceSetting({
    id: "runtime.commandReviewerProvider",
    default: "off",
    options: ["off", "anthropic-messages", "google-generate-content", "openai-responses"],
    description: `A model that rates each command's risk before the approval runs; needs a model and a credential below.${RESTART}`,
    ui: { tab: knob.tab, group: "Command review", label: "Reviewer provider" },
    scopes: knob.scopes,
    hot: knob.hot,
  }),
);
const reviewerModel = sensitive(
  textSetting({
    id: "runtime.commandReviewerModel",
    default: "",
    empty: true,
    description: `Reference of the model that reviews commands.${RESTART}`,
    ui: { tab: knob.tab, group: "Command review", label: "Reviewer model" },
    scopes: knob.scopes,
    hot: knob.hot,
  }),
);
const reviewerCredential = sensitive(
  textSetting({
    id: "runtime.commandReviewerCredential",
    default: "",
    empty: true,
    description: `Reference of the stored credential the reviewer uses; never the secret itself.${RESTART}`,
    ui: { tab: knob.tab, group: "Command review", label: "Reviewer credential" },
    scopes: knob.scopes,
    hot: knob.hot,
  }),
);
const reviewerMaximumRisk = sensitive(
  choiceSetting({
    id: "runtime.commandReviewerMaximumRisk",
    default: "moderate",
    options: ["low", "moderate", "high", "critical"],
    description: `Highest risk the reviewer may clear without asking you.${RESTART}`,
    ui: { tab: knob.tab, group: "Command review", label: "Reviewer risk ceiling" },
    scopes: knob.scopes,
    hot: knob.hot,
  }),
);

export const RUNTIME_LIMIT_SETTINGS = [
  commandOutputBytes,
  commandTimeoutSeconds,
  commandEnvPass,
  backgroundCommands,
  maxRunningJobs,
  jobOutputBytes,
  jobDeadlineMinutes,
  waitDefaultSeconds,
  waitMaxSeconds,
  readMaxBytes,
  searchExcludes,
  withholdTools,
  toolIntent,
  toolDescriptionOverrides,
  originalStreamBytes,
  originalRetentionDays,
  reviewerProvider,
  reviewerModel,
  reviewerCredential,
  reviewerMaximumRisk,
] as const;

const names = (value: string) => value.split(",").filter((entry) => entry !== "");

/** The limits and tool choices the runtime is launched with, as its `--tuning` argument reads them. */
export function runtimeTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
): Record<string, unknown> {
  return {
    commandOutputBytes: get(commandOutputBytes),
    commandTimeoutSeconds: get(commandTimeoutSeconds),
    commandEnvPass: names(get(commandEnvPass)),
    backgroundCommands: get(backgroundCommands),
    maxRunningJobs: get(maxRunningJobs),
    jobOutputBytes: get(jobOutputBytes),
    jobDeadlineMinutes: get(jobDeadlineMinutes),
    stopJobsWithRun: get(jobsStopWithRun),
    autoDeliverJobs: get(jobsAutoDeliver),
    autoBackgroundSeconds: get(jobsAutoBackground),
    jobWatchMaxLines: get(jobsWatchMaxLines),
    jobWatchIntervalSeconds: get(jobsWatchInterval),
    waitDefaultSeconds: get(waitDefaultSeconds),
    waitMaxSeconds: get(waitMaxSeconds),
    readMaxBytes: get(readMaxBytes),
    searchExcludes: names(get(searchExcludes)),
    withholdTools: names(get(withholdTools)),
    toolIntent: get(toolIntent),
    toolDescriptions: get(toolDescriptionOverrides),
    originalStreamBytes: get(originalStreamBytes),
    originalRetentionDays: get(originalRetentionDays),
    ...commandSafetyTuning(get),
    ...networkProxyTuning(get),
    ...deniedPathsTuning(get),
    ...turnGuardTuning(get),
    ...toolsTuning(get),
    ...promptKnobsTuning(get),
  };
}

/** The command reviewer to launch the runtime with; undefined unless provider, model and credential are all set. */
export function commandReviewer(get: <T>(definition: SettingDefinition<T>) => T) {
  const provider = get(reviewerProvider);
  const model = get(reviewerModel);
  const credential = get(reviewerCredential);
  return provider === "off" || model === "" || credential === ""
    ? undefined
    : { provider, model, credential, maximumRisk: get(reviewerMaximumRisk) };
}
