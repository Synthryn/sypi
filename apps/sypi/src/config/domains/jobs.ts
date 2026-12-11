import {
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { TODO_COLORS, type TodoColor } from "./todos.ts";

/** How a job reads on screen: an exit code of 0 is `done`, any other ending that is not a stop is `failed`. */
const JOB_STATES = ["running", "done", "failed", "cancelled", "timed_out"] as const;
export type JobState = (typeof JOB_STATES)[number];

const GLYPHS: Record<JobState, string> = {
  running: "\u25c6",
  done: "\u25cf",
  failed: "\u2715",
  cancelled: "\u25a0",
  timed_out: "\u25b2",
};
const COLORS: Record<JobState, TodoColor> = {
  running: "accent",
  done: "success",
  failed: "danger",
  cancelled: "subtle",
  timed_out: "warning",
};
const CHIPS: Record<JobState, string> = {
  running: "running",
  done: "exit {code}",
  failed: "exit {code}",
  cancelled: "cancelled",
  timed_out: "timed out",
};

const ui = (group: string, label: string) => ({ tab: "Agents", group, label });
const cap = (word: string) =>
  word.replace(/(^|_)(\w)/gu, (_all, _sep: string, c: string) => c.toUpperCase());
const text = (
  key: string,
  value: string,
  label: string,
  description: string,
  group = "Background jobs",
) =>
  textSetting({
    id: `jobs.${key}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Labels", group, label },
  });
const forEach = <K extends string, V>(keys: readonly K[], make: (key: K) => V) =>
  Object.fromEntries(keys.map((key) => [key, make(key)])) as Record<K, V>;

const jobsEnabled = boolSetting({
  id: "jobs.enabled",
  default: true,
  description:
    "Show the jobs tray and its status segment, and open job output; commands the agent runs in the background keep running when off.",
  ui: ui("Jobs", "Show background jobs"),
});
const jobsMaxRows = intSetting({
  id: "jobs.maxRows",
  default: 6,
  min: 1,
  max: 50,
  description: "Jobs the tray lists before it summarises the rest.",
  ui: ui("Jobs", "Rows"),
});
const jobsHideFinished = intSetting({
  id: "jobs.hideFinishedSeconds",
  default: 300,
  min: 0,
  max: 86400,
  description: "Seconds a finished job stays in the tray; 0 keeps it until the session ends.",
  ui: ui("Jobs", "Keep finished for (s)"),
});
const jobsShowTail = boolSetting({
  id: "jobs.showTail",
  default: true,
  description: "Show the newest lines of each job's output under it.",
  ui: ui("Jobs", "Show output preview"),
});
const jobsTailLines = intSetting({
  id: "jobs.tailLines",
  default: 2,
  min: 1,
  max: 10,
  description: "Lines of output the preview under each job shows.",
  ui: ui("Jobs", "Preview lines"),
});
const jobsShowElapsed = boolSetting({
  id: "jobs.showElapsed",
  default: true,
  description: "Show how long each job has run.",
  ui: ui("Jobs", "Show elapsed time"),
});
const jobsTickMs = intSetting({
  id: "jobs.tickMs",
  default: 1000,
  min: 100,
  max: 60000,
  description: "Milliseconds between redraws of the running time of active jobs.",
  ui: ui("Jobs", "Elapsed redraw (ms)"),
});
const jobsSegmentIdle = boolSetting({
  id: "jobs.segmentWhenIdle",
  default: false,
  description: "Keep the status segment with nothing running (it reads 0) instead of hiding it.",
  ui: ui("Jobs", "Segment when none run"),
});
export const jobsStopWithRun = sensitive(
  boolSetting({
    id: "jobs.stopWithRun",
    default: true,
    description:
      "Stopping a run also stops the background commands it started; off lets them keep running until they end or SyPi closes. Read when the runtime starts.",
    ui: ui("Jobs", "Stop jobs with the run"),
    scopes: ["global"],
    hot: false,
  }),
);
export const jobsAutoDeliver = boolSetting({
  id: "jobs.autoDeliver",
  default: true,
  description:
    "Tell the agent when a background command ends, and pass on output lines it asked to watch for, without a wait call; off leaves the agent to call wait. Read when the runtime starts.",
  ui: ui("Jobs", "Deliver job results to the agent"),
  scopes: ["global"],
  hot: false,
});
export const jobsAutoBackground = intSetting({
  id: "jobs.autoBackgroundSeconds",
  default: 20,
  min: 0,
  max: 3600,
  description:
    "A command the agent runs in the foreground that is still going after this many seconds moves to the background as a job, and the agent is told its job id; 0 keeps every command in front. Read when the runtime starts.",
  ui: ui("Jobs", "Move slow commands to background after (s)"),
  scopes: ["global"],
  hot: false,
});
export const jobsWatchMaxLines = intSetting({
  id: "jobs.watchMaxLines",
  default: 20,
  min: 1,
  max: 200,
  description:
    "Most output lines of one job that are sent to the agent because they matched the pattern it asked to watch; after that the job stays silent. Read when the runtime starts.",
  ui: ui("Jobs", "Watched lines per job"),
  scopes: ["global"],
  hot: false,
});
export const jobsWatchInterval = intSetting({
  id: "jobs.watchIntervalSeconds",
  default: 10,
  min: 1,
  max: 300,
  description:
    "Least seconds between two messages of watched output lines from one job; lines in between are sent together. Read when the runtime starts.",
  ui: ui("Jobs", "Watched lines interval (s)"),
  scopes: ["global"],
  hot: false,
});
const jobsViewBytes = intSetting({
  id: "jobs.viewBytes",
  default: 16384,
  min: 1024,
  max: 262144,
  description: "Bytes of a job's newest output its viewer loads.",
  ui: ui("Viewer", "Output loaded (bytes)"),
});
const jobsViewMaxRows = intSetting({
  id: "jobs.viewMaxRows",
  default: 14,
  min: 3,
  max: 100,
  description: "Lines of output the viewer shows at once; it follows the end while the job runs.",
  ui: ui("Viewer", "Output lines"),
});
const jobsTitle = text("title", "Jobs", "Title", "Heading of the tray.", "Jobs");
const jobsSegmentLabel = text(
  "segmentLabel",
  "jobs",
  "Segment label",
  "Word the jobs status segment starts with.",
);
const jobsSegmentFormat = text(
  "segmentFormat",
  "{label} {running}",
  "Segment format",
  "Jobs segment; {label}, {running} (jobs still running) and {total} (jobs listed) are replaced.",
);
const jobsViewTitle = text("viewTitle", "Job", "Viewer title", "Heading of an open job.");
const jobsCancelLabel = text(
  "cancelLabel",
  "Cancel",
  "Cancel button",
  "Button that stops one job.",
);
const jobsCloseLabel = text(
  "closeLabel",
  "Close",
  "Close button",
  "Button that closes the viewer.",
);
const jobsEmptyOutput = text(
  "emptyOutput",
  "No output yet.",
  "Empty output",
  "Shown while a job has written nothing.",
);
const jobsEarlierNote = text(
  "earlierNote",
  "\u2026 earlier output not shown",
  "Earlier output note",
  "First line of the viewer when the job wrote more than it loaded.",
);
const jobsLoadFailed = text(
  "loadFailed",
  "Output unavailable",
  "Output failure",
  "Prefix before the reason when the runtime cannot return a job's output.",
);

const jobsGlyphs = forEach(JOB_STATES, (state) =>
  text(
    `glyph${cap(state)}`,
    GLYPHS[state],
    `Glyph: ${state}`,
    `Marker of a job that is ${state}.`,
    "Glyphs",
  ),
);
const jobsColors = forEach(JOB_STATES, (state) =>
  choiceSetting({
    id: `jobs.color${cap(state)}`,
    default: COLORS[state],
    options: TODO_COLORS,
    description: `Theme colour of a job that is ${state}.`,
    ui: ui("Colours", `Colour: ${state}`),
  }),
);
const jobsChips = forEach(JOB_STATES, (state) =>
  text(
    `chip${cap(state)}`,
    CHIPS[state],
    `Status chip: ${state}`,
    `Status chip of a job that is ${state}; {code} is its exit code.`,
    "Status chips",
  ),
);

export const JOBS_SETTINGS = [
  jobsEnabled,
  jobsMaxRows,
  jobsHideFinished,
  jobsShowTail,
  jobsTailLines,
  jobsShowElapsed,
  jobsTickMs,
  jobsSegmentIdle,
  jobsStopWithRun,
  jobsAutoDeliver,
  jobsAutoBackground,
  jobsWatchMaxLines,
  jobsWatchInterval,
  jobsViewBytes,
  jobsViewMaxRows,
  jobsTitle,
  jobsSegmentLabel,
  jobsSegmentFormat,
  jobsViewTitle,
  jobsCancelLabel,
  jobsCloseLabel,
  jobsEmptyOutput,
  jobsEarlierNote,
  jobsLoadFailed,
  ...Object.values(jobsGlyphs),
  ...Object.values(jobsColors),
  ...Object.values(jobsChips),
] as const;

export interface JobsConfig {
  readonly enabled: boolean;
  readonly maxRows: number;
  readonly hideFinishedSeconds: number;
  readonly showTail: boolean;
  readonly tailLines: number;
  readonly showElapsed: boolean;
  readonly tickMs: number;
  readonly segmentWhenIdle: boolean;
  readonly viewBytes: number;
  readonly viewMaxRows: number;
  readonly title: string;
  readonly segmentLabel: string;
  readonly segmentFormat: string;
  readonly viewTitle: string;
  readonly cancelLabel: string;
  readonly closeLabel: string;
  readonly emptyOutput: string;
  readonly earlierNote: string;
  readonly loadFailed: string;
  readonly glyphs: Readonly<Record<JobState, string>>;
  readonly colors: Readonly<Record<JobState, TodoColor>>;
  readonly chips: Readonly<Record<JobState, string>>;
}

export function jobsConfig(get: <T>(definition: SettingDefinition<T>) => T): JobsConfig {
  const pick = <V>(table: Record<JobState, SettingDefinition<V>>) =>
    forEach(JOB_STATES, (state) => get(table[state]));
  return {
    enabled: get(jobsEnabled),
    maxRows: get(jobsMaxRows),
    hideFinishedSeconds: get(jobsHideFinished),
    showTail: get(jobsShowTail),
    tailLines: get(jobsTailLines),
    showElapsed: get(jobsShowElapsed),
    tickMs: get(jobsTickMs),
    segmentWhenIdle: get(jobsSegmentIdle),
    viewBytes: get(jobsViewBytes),
    viewMaxRows: get(jobsViewMaxRows),
    title: get(jobsTitle),
    segmentLabel: get(jobsSegmentLabel),
    segmentFormat: get(jobsSegmentFormat),
    viewTitle: get(jobsViewTitle),
    cancelLabel: get(jobsCancelLabel),
    closeLabel: get(jobsCloseLabel),
    emptyOutput: get(jobsEmptyOutput),
    earlierNote: get(jobsEarlierNote),
    loadFailed: get(jobsLoadFailed),
    glyphs: pick(jobsGlyphs),
    colors: pick(jobsColors),
    chips: pick(jobsChips),
  };
}
