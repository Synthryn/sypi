import { keyHints } from "../hint-keys.ts";
import { useCallback, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, EmptyState, px, useMetrics } from "../../ui/index.ts";
import { matchesChord } from "../composer/model.ts";
import { formatElapsed } from "../intent/model.ts";
import { PageShell, type PageKey } from "../page-shell.tsx";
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
const chordsOf = (chords: string): readonly string[] =>
  chords
    .split(",")
    .map((chord) => chord.trim().replace(/^(left|right|up|down)$/u, "arrow$1"))
    .filter((chord) => chord !== "");

const pressed = (event: PageKey, chords: string): boolean =>
  chordsOf(chords).some((chord) => matchesChord(event, chord));

/** The key settings with the first chord of each, which the hints name. */
const firstKeys = (settings: object): object =>
  Object.fromEntries(
    Object.entries(settings).flatMap(([name, value]: [string, unknown]) =>
      typeof value === "string" ? [[name, chordsOf(value)[0] ?? ""]] : [],
    ),
  );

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
  const ascii = config.appearance.ascii;
  const { columns, rows } = useRenderContext().viewport;
  const state = useStore(replay.state, (s) => s);
  // One function for every render, so the rows and scrubber cells that take it can stay as drawn.
  const select = useCallback((id: string) => replay.select(id), [replay]);
  const entities = useStore(client, (s) => s.entities);
  const frame = replay.frame();
  const { all, visible, at } = frame;
  const stats = statsOf(all, entities);
  const counts = countsOf(all);
  const selected = visible.list[at];
  const side = t.layout === "side" || (t.layout === "auto" && columns >= t.sideMinColumns);
  const listRows = side ? Math.max(3, rows - CHROME_ROWS) : t.listRows;
  const { gap } = theme.spacing[config.density];
  const { page: pad } = useMetrics();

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

  const summaryRaw = fill(t.summary, {
    events: stats.events,
    turns: stats.turns,
    tools: stats.toolCalls,
    files: stats.files.length,
    time: formatElapsed(stats.totalMs, config.intent),
  });
  const summary = ascii ? summaryRaw.replaceAll("\u00b7", "-") : summaryRaw;
  const hints = keyHints(t.hints, firstKeys(t));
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
      hints={hints}
      onKey={onKey}
      close={{ label: t.close, run: () => replay.close() }}
    >
      {all.length === 0 ? (
        <div className={px(pad)}>
          <EmptyState icon="history" title={t.title} hint={t.empty} />
        </div>
      ) : (
        <>
          {t.showSummary && <span className={`${px(pad)} text-subtle`}>{summary}</span>}
          <Scrubber frame={frame} select={select} />
          <div className={`flex flex-row flex-wrap items-center ${px(pad)} ${gap}`}>
            {EVENT_KINDS.map((kind) => (
              <Button
                key={kind}
                label={`${kindChords(t, kind).split(",")[0]} ${kindName(t, kind)} ${counts[kind]}`}
                variant={state.shown[kind] ? "secondary" : "quiet"}
                size="compact"
                iconOnly={false}
                tabStop={false}
                refocus
                onPress={() => replay.toggleKind(kind)}
              />
            ))}
            <div className="flex-1" />
            <Button
              label={t.statsToggle}
              variant={state.stats ? "secondary" : "quiet"}
              size="compact"
              iconOnly={false}
              tabStop={false}
              refocus
              onPress={() => replay.toggleStats()}
            />
          </div>
          {visible.list.length === 0 ? (
            <div className={px(pad)}>
              <EmptyState icon="search" title={t.title} hint={t.noMatch} />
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
                  select={select}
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
