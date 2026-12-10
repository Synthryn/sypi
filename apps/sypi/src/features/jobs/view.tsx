import type { ReactElement } from "react";
import type { TodoColor } from "../../config/domains/todos.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { JobEntity } from "../../state/entities.ts";
import { shallowEqualArray } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { IconButton } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { Card, SectionHeader } from "../../ui/surfaces.tsx";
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
import { Capped, LESS_ONE_CELL } from "../../ui/rounded.tsx";

const COLOR_CLASS: Readonly<Record<TodoColor, string>> = {
  ink: "text-ink",
  subtle: "text-subtle",
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
};

interface Props {
  readonly client: ClientStore;
  readonly jobs: Jobs;
}

function Chip({ job }: { job: JobEntity }): ReactElement {
  const { config } = useEnvironment();
  const state = stateOf(job);
  return (
    <Capped
      fill="bg-raised"
      radius="rounded-chip"
      pad="px-chip-x"
      capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
      className={COLOR_CLASS[config.jobs.colors[state]]}
    >
      {chipText(job, config.jobs)}
    </Capped>
  );
}

function CancelButton({ job, jobs }: { job: JobEntity; jobs: Jobs }): ReactElement | null {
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

/** The session's background jobs: state, command, running time, exit chip and the newest output; a click opens one. */
export function JobTray({ client, jobs }: Props): ReactElement | null {
  const { theme, config } = useEnvironment();
  const settings = config.jobs;
  const all = useStore(client, selectJobs, shallowEqualArray);
  const now = useNow(all.some(isRunning), settings.tickMs);
  const failure = useStore(jobs.ui, (state) => state.failure);
  const shown = visibleJobs(all, now, settings);
  if (shown.length === 0) return null;
  const rows = shown.slice(0, settings.maxRows);
  const hidden = shown.length - rows.length;
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-col px-2 ${gap} ${theme.typography.chrome}`}>
      <SectionHeader title={settings.title} />
      {failure !== undefined && <span className="text-danger">{failure}</span>}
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
                    <span className={COLOR_CLASS[settings.colors[state]]}>
                      {settings.glyphs[state]}
                    </span>
                  }
                  dense
                  subtitle={[chipText(job, settings), settings.showElapsed ? elapsed : ""]
                    .filter((part) => part !== "")
                    .join(" \u00b7 ")}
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
        <span className={COLOR_CLASS[settings.colors[state]]}>{settings.glyphs[state]}</span>
        <span className={`flex-1 min-w-0 truncate ${theme.typography.strong} text-ink`}>
          {settings.viewTitle}
        </span>
        <Chip job={job} />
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
      {ui.failure !== undefined && <span className="text-danger">{ui.failure}</span>}
      {ui.output.status === "failed" && (
        <span className="text-danger">{`${settings.loadFailed}: ${ui.output.reason ?? ""}`}</span>
      )}
      <div className="flex flex-col">
        {earlier && (
          <span className={`text-subtle ${theme.typography.mono}`}>{settings.earlierNote}</span>
        )}
        {shown.length === 0 && ui.output.status !== "loading" && (
          <span className="text-subtle">{settings.emptyOutput}</span>
        )}
        {shown.map((line, index) => (
          <span key={`${index}-${line}`} className={`text-ink ${theme.typography.mono}`}>
            {line === "" ? " " : line}
          </span>
        ))}
      </div>
    </Card>
  );
}
