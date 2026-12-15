import type { ReactElement } from "react";
import type { JobState } from "../../config/domains/jobs.ts";
import type { TodoColor } from "../../config/domains/todos.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { JobEntity } from "../../state/entities.ts";
import { shallowEqualArray } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Theme } from "../../theme/tokens.ts";
import {
  Badge,
  Card,
  EmptyState,
  IconButton,
  ListRow,
  Loading,
  Notice,
  Output,
  SectionHeader,
  StatusDot,
  type Tone,
} from "../../ui/index.ts";
import { useNow } from "../subscription/clock.ts";
import { formatElapsed } from "../subagents/model.ts";
import {
  chipText,
  elapsedOf,
  isRunning,
  lastLines,
  selectJobs,
  stateOf,
  visibleJobs,
  type Jobs,
} from "./model.ts";

const COLOR_CLASS: Readonly<Record<TodoColor, string>> = {
  ink: "text-ink",
  subtle: "text-subtle",
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
};

const COLOR_TONE: Readonly<Record<TodoColor, Tone>> = {
  ink: "neutral",
  subtle: "muted",
  accent: "accent",
  success: "success",
  warning: "warning",
  danger: "danger",
  info: "info",
};

const ASCII_ONLY = /^[\x20-\x7e]*$/u;

const ASCII_GLYPH_FALLBACK: Readonly<Record<JobState, string>> = {
  running: "*",
  done: "+",
  failed: "x",
  cancelled: "#",
  timed_out: "!",
};

function resolveAsciiText(text: string, ascii: boolean): string {
  if (!ascii) return text;
  return text.replaceAll("\u2026", "...").replaceAll("\u2013", "-").replaceAll("\u00b7", "-");
}

function resolveJobGlyph(
  state: JobState,
  configured: string,
  ascii: boolean,
  icons: Theme["icons"],
): string {
  if (!ascii) return configured;
  if (configured !== "" && ASCII_ONLY.test(configured)) return configured;
  const themed: Readonly<Record<JobState, string>> = {
    running: ASCII_GLYPH_FALLBACK.running,
    done: icons.success,
    failed: icons.danger,
    cancelled: icons.stop,
    timed_out: icons.warning,
  };
  const candidate = themed[state];
  return candidate !== "" && ASCII_ONLY.test(candidate) ? candidate : ASCII_GLYPH_FALLBACK[state];
}

function JobStatusGlyph({
  state,
  configured,
  color,
}: {
  readonly state: JobState;
  readonly configured: string;
  readonly color: TodoColor;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ascii = config.appearance.ascii;
  const isCustomAscii = configured !== "" && ASCII_ONLY.test(configured);
  if ((state === "done" || (ascii && state === "running")) && !isCustomAscii) {
    return <StatusDot tone={COLOR_TONE[color]} />;
  }
  return (
    <span className={COLOR_CLASS[color]}>
      {resolveJobGlyph(state, configured, ascii, theme.icons)}
    </span>
  );
}

interface Props {
  readonly client: ClientStore;
  readonly jobs: Jobs;
}

function JobBadge({ job }: { readonly job: JobEntity }): ReactElement {
  const { config } = useEnvironment();
  const state = stateOf(job);
  const ascii = config.appearance.ascii;
  return (
    <Badge tone={COLOR_TONE[config.jobs.colors[state]]}>
      {resolveAsciiText(chipText(job, config.jobs, ascii), ascii)}
    </Badge>
  );
}

function CancelButton({
  job,
  jobs,
}: {
  readonly job: JobEntity;
  readonly jobs: Jobs;
}): ReactElement | null {
  const { config } = useEnvironment();
  if (!isRunning(job)) return null;
  return (
    <IconButton
      icon="stop"
      variant="quiet"
      label={config.jobs.cancelLabel}
      onPress={() => void jobs.cancel(job.id)}
    />
  );
}

/** The session's background jobs: state, command, running time, exit badge and the newest output; a click opens one. */
export function JobTray({ client, jobs }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.jobs;
  const ascii = config.appearance.ascii;
  const all = useStore(client, selectJobs, shallowEqualArray);
  const now = useNow(all.some(isRunning), settings.tickMs);
  const failure = useStore(jobs.ui, (state) => state.failure);
  const shown = visibleJobs(all, now, settings);
  if (shown.length === 0) return null;
  const rows = shown.slice(0, settings.maxRows);
  const hidden = shown.length - rows.length;
  const { gap } = theme.spacing[config.density];
  const sep = ascii ? " - " : " \u00b7 ";
  return (
    <div className={`flex flex-col px-2 ${gap} ${theme.typography.chrome}`}>
      <SectionHeader title={settings.title} />
      {failure !== undefined && <Notice tone="danger">{failure}</Notice>}
      {rows.map((job) => {
        const state = stateOf(job);
        const preview = settings.showTail ? lastLines(job.tail, settings.tailLines) : [];
        const elapsed = formatElapsed(elapsedOf(job, now));
        return (
          <div key={job.id} className="flex flex-col">
            <div className={`flex flex-row items-center ${gap}`}>
              <div className="flex flex-col flex-1 min-w-0">
                <ListRow
                  title={job.label}
                  leading={
                    <JobStatusGlyph
                      state={state}
                      configured={settings.glyphs[state]}
                      color={settings.colors[state]}
                    />
                  }
                  dense
                  subtitle={[
                    resolveAsciiText(chipText(job, settings, ascii), ascii),
                    settings.showElapsed ? elapsed : "",
                  ]
                    .filter((part) => part !== "")
                    .join(sep)}
                  onPress={() => void jobs.open(job.id)}
                />
              </div>
              <CancelButton job={job} jobs={jobs} />
            </div>
            {preview.map((line, index) => (
              <span
                key={`${job.id}-${index}`}
                className={`truncate text-subtle pl-6 ${theme.typography.mono}`}
              >
                {line}
              </span>
            ))}
          </div>
        );
      })}
      {hidden > 0 && <span className="text-subtle">{`+${hidden}`}</span>}
    </div>
  );
}

/** The open job's command, status and its newest output, with the way to cancel or close it. */
export function JobViewer({ client, jobs }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.jobs;
  const ascii = config.appearance.ascii;
  const ui = useStore(jobs.ui, (state) => state);
  const job = useStore(client, (state) => selectJobs(state).find((entry) => entry.id === ui.open));
  const now = useNow(job !== undefined && isRunning(job), settings.tickMs);
  if (!settings.enabled || job === undefined) return null;
  const { gap } = theme.spacing[config.density];
  const state = stateOf(job);
  const lines = ui.output.text === "" ? [] : ui.output.text.replace(/\n$/u, "").split("\n");
  const shown = lines.slice(-settings.viewMaxRows);
  const earlier = ui.output.earlier || shown.length < lines.length;
  return (
    <Card className={`${gap} ${theme.typography.chrome}`}>
      <div className={`flex flex-row items-center ${gap}`}>
        <JobStatusGlyph
          state={state}
          configured={settings.glyphs[state]}
          color={settings.colors[state]}
        />
        <span className={`flex-1 min-w-0 truncate ${theme.typography.strong} text-ink`}>
          {settings.viewTitle}
        </span>
        <JobBadge job={job} />
        {settings.showElapsed && (
          <span className="text-subtle">{formatElapsed(elapsedOf(job, now))}</span>
        )}
        <CancelButton job={job} jobs={jobs} />
        <IconButton
          icon="close"
          variant="quiet"
          label={settings.closeLabel}
          onPress={() => jobs.close()}
        />
      </div>
      <span className={`truncate text-subtle ${theme.typography.mono}`}>{job.label}</span>
      {ui.failure !== undefined && <Notice tone="danger">{ui.failure}</Notice>}
      {ui.output.status === "failed" && (
        <Notice tone="danger">{`${settings.loadFailed}: ${ui.output.reason ?? ""}`}</Notice>
      )}
      {shown.length === 0 && ui.output.status === "loading" ? (
        <Loading label={ascii ? "Loading output..." : "Loading output\u2026"} />
      ) : shown.length === 0 && ui.output.status !== "failed" ? (
        <EmptyState icon="jobs" title={settings.emptyOutput} />
      ) : (
        <Output bare>
          <div className="flex flex-col">
            {earlier && (
              <span className={`text-subtle ${theme.typography.mono}`}>
                {resolveAsciiText(settings.earlierNote, ascii)}
              </span>
            )}
            {shown.map((line, index) => (
              <span key={`${index}-${line}`} className={`text-ink ${theme.typography.mono}`}>
                {line === "" ? " " : line}
              </span>
            ))}
          </div>
        </Output>
      )}
    </Card>
  );
}
