import { version } from "../../../../../packages/runtime/src/package-version.ts";
import { cells, graphemes } from "../../text/graphemes.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { workspaceParts } from "../../shell/workspace-parts.ts";
import type { AppState } from "../../state/app-state.ts";
import type { ClientState } from "../../state/client-store.ts";
import type { Theme } from "../../theme/tokens.ts";
import type { SegmentTone } from "./layout.ts";
import {
  batterySegment,
  costSegment,
  diffSegment,
  gitSegment,
  loadSegment,
  versionsSegment,
} from "./machine-segments.ts";
import type { Readings } from "./probes.ts";
import { machineLabel } from "./host-facts.ts";
import { clockSegment, focusSegment } from "./time-segments.ts";
import {
  cacheSegment,
  effortSegment,
  elapsedSegment,
  modelSegment,
  rateSegment,
  tokensSegment,
} from "./usage-segments.ts";

/** What a segment may show. Plain data: segments are pure functions of it. */
export interface SegmentData {
  readonly app: AppState;
  /** The session the screen shows. */
  readonly sessionId: string | undefined;
  /** Status of the active session's latest run; `undefined` with none. */
  readonly run: "running" | "approval" | "done" | "failed" | "cancelled" | undefined;
  /** Host facts worth showing, e.g. `["ssh", "tmux"]`; empty on a plain local terminal. */
  readonly host: readonly string[];
  readonly theme: Theme;
  /** Epoch milliseconds when the bar was drawn; segments that count down read it. */
  readonly now: number;
  readonly config: SypiConfig;
  /** What the git, cost, load, battery and tool-version segments last read (see `probes.ts`). */
  readonly readings: Readings;
}

/** A segment's text with the tone its publisher gave it. */
export interface TonedText {
  readonly text: string;
  readonly tone: SegmentTone;
  /** `"minute"`: the text follows the wall clock, so the bar redraws at each minute while it shows. */
  readonly refresh?: "minute";
  /** Action a press on the segment runs (see `ACTION_OF` for the core segments' defaults). */
  readonly action?: string;
}

/** Text a segment draws, or `null` to hide it. Contributors to `statusline.segment.<id>` use this shape. */
export type SegmentRender = (data: SegmentData) => string | TonedText | null;

/** The active session's latest run status; `approval` while a tool call waits for the person's answer. */
export function latestRun(state: ClientState): SegmentData["run"] {
  const sessionId = state.activeSessionId;
  for (const approval of Object.values(state.entities.approvals)) {
    if (approval.sessionId === sessionId && approval.status === "pending") return "approval";
  }
  const runIds = sessionId === undefined ? undefined : state.entities.sessions[sessionId]?.runIds;
  const last = runIds?.at(-1);
  return last === undefined ? undefined : state.entities.runs[last]?.status;
}

/**
 * Cuts the middle of a path to fit `max` cells: the root-ish first folder (`~`, `/Users`) stays at the
 * start, then `ellipsis`, then as many of the last folders as fit. When even the first folder and the
 * name do not fit it is dropped too, and finally the name loses its head.
 */
export function shortenPath(path: string, max: number, ellipsis: string): string {
  if (cells(path) <= max) return path;
  const parts = path.split("/");
  const rooted = parts[0] === "";
  const head = rooted ? `/${parts[1] ?? ""}` : (parts[0] ?? "");
  const rest = parts.slice(rooted ? 2 : 1);
  const tail = (room: number): string | undefined => {
    let kept = "";
    for (const part of rest.toReversed()) {
      const next = kept === "" ? part : `${part}/${kept}`;
      if (cells(next) > room) break;
      kept = next;
    }
    return kept === "" ? undefined : kept;
  };
  const withHead = tail(max - cells(head) - cells(ellipsis) - 2);
  if (rest.length > 1 && withHead !== undefined) return `${head}/${ellipsis}/${withHead}`;
  const bare = tail(max - cells(ellipsis) - 1);
  if (bare !== undefined) return `${ellipsis}/${bare}`;
  const name = parts.at(-1) ?? "";
  let room = max - cells(ellipsis);
  let end = "";
  for (const part of graphemes(name).toReversed()) {
    room -= cells(part);
    if (room < 0) break;
    end = `${part}${end}`;
  }
  return `${ellipsis}${end}`;
}

/** The workspace as `statusline.workspaceStyle` words it: the home-relative path cut to fit, the folder's name, or the path with leading folders cut to their first letter. */
export function workspaceLabel(
  workspace: string,
  sc: Pick<SypiConfig["statusline"], "workspaceStyle" | "workspaceMax" | "ellipsis">,
): string {
  const path = workspaceParts(workspace).path;
  if (sc.workspaceStyle === "name") return workspaceParts(workspace).name;
  if (sc.workspaceStyle === "short") {
    const parts = path.split("/");
    return parts
      .map((part, at) =>
        at < parts.length - 1 && part.length > 1 && part !== "~" ? part.charAt(0) : part,
      )
      .join("/");
  }
  return shortenPath(path, sc.workspaceMax, sc.ellipsis);
}

let appVersion: string | undefined;

export const BUILTIN_SEGMENTS: Readonly<Record<string, SegmentRender>> = {
  runtime: ({ config }) => ({ text: config.statusline.runtimeLabel, tone: "success" }),
  profile: ({ app }) => app.runtime?.profile ?? null,
  workspace: ({ app, config }) =>
    app.runtime === undefined ? null : workspaceLabel(app.runtime.workspace, config.statusline),
  model: modelSegment,
  effort: effortSegment,
  run: ({ run, config }) =>
    run === "approval"
      ? { text: config.statusline.run.approval, tone: "warning" }
      : // A run the person stopped leaves nothing to report: the app is idle again.
        config.statusline.run[run === "running" || run === "failed" ? run : "idle"],
  theme: ({ theme }) => theme.name,
  clock: clockSegment,
  focus: focusSegment,
  git: gitSegment,
  diff: diffSegment,
  cost: costSegment,
  load: loadSegment,
  battery: batterySegment,
  versions: versionsSegment,
  // The app's own version, read once from its package.json.
  version: () => `v${(appVersion ??= version())}`,
  tokens: tokensSegment,
  cache: cacheSegment,
  rate: rateSegment,
  elapsed: elapsedSegment,
  host: ({ host, app, config }) => {
    const runtimeHost = machineLabel(
      app.runtime?.host ?? config.statusline.runtimeHost,
      config.statusline,
    );
    const parts = runtimeHost === "" ? host : [...host, runtimeHost];
    return parts.length === 0 ? null : parts.join(config.statusline.hostJoin);
  },
};

/**
 * The actions a core segment opens when pressed, the first one installed, unless its render names
 * another. The folder opens the projects switcher to pick a directory, else the file tree.
 */
export const ACTION_OF: Readonly<Record<string, readonly string[]>> = {
  runtime: ["status.open"],
  profile: ["profile.pick"],
  workspace: ["projects.open", "explorer.open"],
  model: ["model.pick"],
  // A bare theme switch opens the theme picker.
  theme: ["theme.set"],
  agents: ["agents.open"],
  jobs: ["jobs.open"],
  notifications: ["center.open"],
  context: ["context.open"],
  tokens: ["context.open"],
};
