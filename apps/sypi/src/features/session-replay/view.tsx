import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore } from "../../state/store.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { formatElapsed } from "../intent/model.ts";
import { PageShell, type PageKey } from "../page-shell.tsx";
import { fill } from "../session-commands/model.ts";
import { EmptyState } from "../ui.tsx";
import { Detail } from "./detail.tsx";
import { EventList } from "./list.tsx";
import { countsOf, EVENT_KINDS, statsOf } from "./model.ts";
import { kindChords, kindName } from "./present.ts";
import { Scrubber } from "./scrubber.tsx";
import type { Replay } from "./state.ts";
import { StatsPanel } from "./stats-panel.tsx";

/** Rows the page keeps for everything but the list: header, shell, summary, scrubber, filters, hints. */
const CHROME_ROWS = 9;

/** Several chords separated by commas; `left` and its kin are the arrow keys. */
function pressed(event: PageKey, chords: string): boolean {
  return chords
    .split(",")
    .map((chord) => chord.trim().replace(/^(left|right|up|down)$/u, "arrow$1"))
    .some((chord) => chord !== "" && matchesChord(event, chord));
}

/** The timeline page: filters and scrubber on top, the events beside or over the selected event's detail. */
export function ReplayView({
  replay,
  client,
}: {
  readonly replay: Replay;
  readonly client: ClientStore;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const t = config.replay;
  const { columns, rows } = useRenderContext().viewport;
  const state = useStore(replay.state, (s) => s);
  const entities = useStore(client, (s) => s.entities);
  const frame = replay.frame();
  const { all, visible, at } = frame;
  const stats = statsOf(all, entities);
  const counts = countsOf(all);
  const selected = visible.list[at];
  const side = t.layout === "side" || (t.layout === "auto" && columns >= t.sideMinColumns);
  const listRows = side ? Math.max(3, rows - CHROME_ROWS) : t.listRows;
  const { gap } = theme.spacing[config.density];

  const onKey = (event: PageKey): boolean => {
    if (event.modifiers.length === 0 && event.key === "Escape") {
      replay.close();
      return true;
    }
    const keys: readonly (readonly [string, () => void])[] = [
      [t.keyPrev, () => replay.move(-1)],
      [t.keyNext, () => replay.move(1)],
      [t.keyPageUp, () => replay.move(-listRows)],
      [t.keyPageDown, () => replay.move(listRows)],
      [t.keyPrevTurn, () => replay.moveTurn(-1)],
      [t.keyNextTurn, () => replay.moveTurn(1)],
      [t.keyFirst, () => replay.edge("first")],
      [t.keyLast, () => replay.edge("last")],
      [t.keyJump, () => replay.jump()],
      [t.keyStats, () => replay.toggleStats()],
      ...EVENT_KINDS.map((kind): readonly [string, () => void] => [
        kindChords(t, kind),
        () => replay.toggleKind(kind),
      ]),
    ];
    const hit = keys.find(([chords]) => pressed(event, chords));
    hit?.[1]();
    return hit !== undefined;
  };

  const summary = fill(t.summary, {
    events: stats.events,
    turns: stats.turns,
    tools: stats.toolCalls,
    files: stats.files.length,
    time: formatElapsed(stats.totalMs, config.intent),
  });
  const detail =
    state.stats || selected === undefined ? (
      <StatsPanel stats={stats} />
    ) : (
      <Detail
        client={client}
        sessionId={state.sessionId ?? ""}
        event={selected}
        jump={() => replay.jump()}
      />
    );
  return (
    <PageShell
      title={t.title}
      hints={t.hints}
      onKey={onKey}
      close={{ label: t.close, run: () => replay.close() }}
    >
      {all.length === 0 ? (
        <div className="px-2">
          <EmptyState title={t.title} text={t.empty} />
        </div>
      ) : (
        <>
          {t.showSummary && <span className="px-2 text-subtle">{summary}</span>}
          <Scrubber frame={frame} select={(id) => replay.select(id)} />
          <div className={`flex flex-row px-2 ${gap}`}>
            {EVENT_KINDS.map((kind) => (
              <button
                key={kind}
                className={`px-2 shrink-0 ${theme.radius.control} ${state.shown[kind] ? "bg-selected text-ink" : "text-subtle"}`}
                onClick={() => replay.toggleKind(kind)}
              >
                {`${kindChords(t, kind).split(",")[0]} ${kindName(t, kind)} ${counts[kind]}`}
              </button>
            ))}
            <div className="flex-1" />
            <button
              className={`px-2 ${theme.radius.control} ${state.stats ? "bg-selected text-ink" : "text-subtle"}`}
              onClick={() => replay.toggleStats()}
            >
              {t.statsToggle}
            </button>
          </div>
          {visible.list.length === 0 ? (
            <div className="px-2">
              <EmptyState title={t.title} text={t.noMatch} />
            </div>
          ) : (
            <div className={`flex ${side ? "flex-row" : "flex-col"} flex-1 min-h-0 ${gap}`}>
              <div
                className={`flex flex-col min-w-0 ${side ? "flex-1" : ""}`}
                style={side ? undefined : { height: `${t.listRows}rem` }}
              >
                <EventList
                  client={client}
                  frame={frame}
                  rows={listRows}
                  longest={stats.longestMs}
                  select={(id) => replay.select(id)}
                />
              </div>
              <div
                className={`flex flex-col min-h-0 ${side ? "shrink-0" : "flex-1"}`}
                style={side ? { width: `${t.detailWidth}ch` } : undefined}
              >
                {detail}
              </div>
            </div>
          )}
        </>
      )}
    </PageShell>
  );
}
