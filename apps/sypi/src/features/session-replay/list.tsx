import { memo, type ReactElement } from "react";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { formatElapsed } from "../intent/model.ts";
import { Prose } from "../../text/prose.tsx";
import type { Frame } from "./state.ts";
import type { TimelineEvent } from "./model.ts";
import { Bar } from "./bar.tsx";
import { iconOf, titleOf, toneOf } from "./present.ts";
import { fill } from "../../text/template.ts";

/** The first row of a window of `rows` rows that keeps `at` in the middle without leaving the list. */
export const windowStart = (at: number, total: number, rows: number): number =>
  Math.max(0, Math.min(at - Math.floor(rows / 2), total - rows));

const Row = memo(function Row({
  state,
  event,
  selected,
  longest,
  select,
}: {
  readonly state: ClientState;
  readonly event: TimelineEvent;
  readonly selected: boolean;
  readonly longest: number;
  readonly select: (id: string) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.replay;
  const timing =
    event.tool === undefined ? undefined : state.entities.toolTimings[event.toolCallId ?? ""];
  const tone = toneOf(t, event.kind);
  const opens = event.kind === "message" && event.role === "user";
  return (
    <button
      data-testid={`replay-event-${event.id}`}
      className={`flex flex-row items-center gap-2 px-2 w-full text-left ${theme.radius.control} ${selected ? "bg-selected" : ""}`}
      onClick={() => select(event.id)}
    >
      <span className="shrink-0 text-subtle" style={{ width: "4rem" }}>
        {opens ? fill(t.turnLabel, { n: event.turn }) : ""}
      </span>
      <span className={`shrink-0 ${tone}`}>{iconOf(event, theme, config)}</span>
      <Prose
        text={titleOf(state, event, config)}
        className={`flex-1 min-w-0 truncate ${selected ? `${theme.typography.strong} text-ink` : "text-ink"}`}
      />
      {t.showDurations && timing !== undefined && (
        <span className="shrink-0 text-subtle">
          {formatElapsed(timing.elapsedMs, config.intent)}
        </span>
      )}
      {t.barWidth > 0 && timing !== undefined && (
        <Bar ms={timing.elapsedMs} longest={longest} width={t.barWidth} tone={tone} />
      )}
    </button>
  );
});

/** The visible events, `rows` of them at a time around the selection: a long session costs no more than a short one. */
export function EventList({
  client,
  frame,
  rows,
  longest,
  select,
}: {
  readonly client: ClientStore;
  readonly frame: Frame;
  readonly rows: number;
  readonly longest: number;
  readonly select: (id: string) => void;
}): ReactElement {
  const state = useStore(client, (s) => s);
  const { list } = frame.visible;
  const start = windowStart(frame.at, list.length, rows);
  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden">
      {list.slice(start, start + rows).map((event, i) => (
        <Row
          key={event.id}
          state={state}
          event={event}
          selected={start + i === frame.at}
          longest={longest}
          select={select}
        />
      ))}
    </div>
  );
}
