import type { ReactElement } from "react";
import type { TodoColor } from "../../config/domains/todos.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { JobEntity } from "../../state/entities.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { chipText, lastLines, stateOf } from "../jobs/model.ts";
import { formatElapsed } from "../subagents/model.ts";
import { Button } from "../../ui/button.tsx";
import { ControlHeight } from "../../ui/control-size.ts";
import { useBarHeight } from "../../ui/metrics.ts";
import { Chip, type Tone } from "../../ui/surfaces.tsx";
import { jobOfCall, parseAnswer, parseWait, type Answer } from "./call-model.ts";
import { str, type Call } from "./model.ts";

const TONE: Readonly<Record<TodoColor, Tone>> = {
  ink: "neutral",
  subtle: "neutral",
  accent: "accent",
  success: "success",
  warning: "warning",
  danger: "danger",
  info: "info",
};

/** The state of a background job in the words and colour the Jobs tray uses. */
function JobChip({ job }: { readonly job: JobEntity }): ReactElement {
  const { config } = useEnvironment();
  return <Chip tone={TONE[config.jobs.colors[stateOf(job)]]} text={chipText(job, config.jobs)} />;
}

/** A background command's card: the job it started, its state, and the way into the Jobs viewer. */
export function JobLink({
  client,
  toolCallId,
  output,
}: {
  readonly client: ClientStore;
  readonly toolCallId: string;
  readonly output: string;
}): ReactElement | null {
  const { config, theme, actions } = useEnvironment();
  const height = useBarHeight();
  const job = useStore(client, (state) =>
    jobOfCall(Object.values(state.entities.jobs), toolCallId, output),
  );
  if (job === undefined) return null;
  const { gap } = theme.spacing[config.density];
  const open = actions.get("jobs.open") !== undefined && config.tools.jobButton !== "";
  return (
    <div className={`flex flex-row items-center ${gap}`}>
      <JobChip job={job} />
      <span className={`flex-1 min-w-0 truncate text-subtle ${theme.typography.mono}`}>
        {job.id}
      </span>
      {open && (
        <ControlHeight value={height}>
          <Button
            label={config.tools.jobButton}
            onPress={() => void actions.run("jobs.open", job.id)}
          />
        </ControlHeight>
      )}
    </div>
  );
}

/** What a `wait` call reported: one row per job with its state, running time and newest output. */
export function WaitBody({
  sessionId,
  output,
}: {
  readonly sessionId: string;
  readonly output: string;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const waited = parseWait(output, sessionId);
  if (waited === undefined) return <span className="text-subtle">{config.tools.waitPending}</span>;
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-col ${gap}`}>
      {waited.jobs.map(({ job, elapsedMs }) => (
        <div key={job.id} className="flex flex-col">
          <div className={`flex flex-row items-center ${gap}`}>
            <JobChip job={job} />
            <span className={`flex-1 min-w-0 truncate text-ink ${theme.typography.mono}`}>
              {job.label}
            </span>
            <span className="text-subtle">{formatElapsed(elapsedMs)}</span>
          </div>
          {lastLines(job.tail, config.jobs.tailLines).map((line, index) => (
            <span
              key={`${job.id}-${index}`}
              className={`truncate text-subtle ${theme.typography.mono}`}
            >
              {line}
            </span>
          ))}
        </div>
      ))}
      {waited.unknown.map((id) => (
        <span key={id} className={`text-warning ${theme.typography.mono}`}>
          {id}
        </span>
      ))}
    </div>
  );
}

/** The chips that say how a question ended: the chosen options, the typed answer, or why there is none. */
function AnswerChips({ answer }: { readonly answer: Answer | undefined }): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.tools;
  const { gap } = theme.spacing[config.density];
  if (answer === undefined) return <Chip tone="warning" text={t.askPending} />;
  const chosen = answer.selected.map((label) => <Chip key={label} tone="accent" text={label} />);
  return (
    <div className={`flex flex-row flex-wrap items-center ${gap}`}>
      {answer.outcome === "skipped" && <Chip text={t.askSkipped} />}
      {answer.outcome === "timed-out" && <Chip tone="warning" text={t.askTimedOut} />}
      {chosen}
      {answer.text !== "" && (
        <span selectable className={`px-2 bg-raised text-ink break-words rounded-block`}>
          {answer.text}
        </span>
      )}
    </div>
  );
}

/** A question the model asked: what it asked and, once there is one, the answer as chips. */
export function AskBody({
  call,
  output,
}: {
  readonly call: Call;
  readonly output: string;
}): ReactElement {
  const answer = parseAnswer(output);
  const question = str(call.args, "question") || answer?.question || call.text;
  return (
    <div className="flex flex-col">
      <span className="text-ink break-words">{question}</span>
      <AnswerChips answer={answer} />
    </div>
  );
}
