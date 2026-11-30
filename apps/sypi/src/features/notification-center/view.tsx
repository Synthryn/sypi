import { useRef, useState, type ReactElement } from "react";
import { useRenderContext, type DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { Prose } from "../../text/prose.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../todos/model.ts";
import type { ToastTone } from "../toasts/hub.ts";
import { useNarrow } from "../../shell/responsive.ts";
import { Button } from "../../ui/button.tsx";
import { SearchField } from "../../ui/list.tsx";
import { ModalSheet, scrollKey } from "../modal-sheet.tsx";
import {
  applyFilter,
  clock,
  cycle,
  groupByDay,
  quiet,
  SEVERITIES,
  SOURCES,
  sourceIcon,
  sourceName,
  type Entry,
  type Filter,
} from "./model.ts";

const TONE_TEXT: Readonly<Record<ToastTone, string>> = {
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

export interface PanelProps {
  readonly history: Store<readonly Entry[]>;
  readonly dnd: Store<boolean>;
  readonly actions: ActionRegistry;
  readonly close: () => void;
  readonly toggleDnd: () => void;
  readonly markRead: () => void;
  readonly clear: (ids: readonly number[]) => void;
}

function Row({
  entry,
  run,
}: {
  readonly entry: Entry;
  readonly run: (actionId: string, argument: string | undefined) => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const words = config.center;
  const narrow = useNarrow();
  const who = entry.from === "" ? sourceName(words, entry.source) : entry.from;
  return (
    <div className="flex flex-col">
      <div className="flex flex-row gap-1">
        <span className="shrink-0 text-accent" style={{ width: "1ch" }}>
          {entry.read ? " " : words.unreadMark}
        </span>
        <span className="shrink-0 text-subtle">{sourceIcon(words, entry.source)}</span>
        <span className={`shrink-0 ${TONE_TEXT[entry.severity]}`}>
          {theme.icons[entry.severity]}
        </span>
        <div className="flex flex-col flex-1 min-w-0">
          {entry.title !== "" && (
            <Prose text={entry.title} className={`${theme.typography.strong} text-ink`} />
          )}
          <Prose text={entry.text} className="text-ink" />
        </div>
        {!narrow && (
          <span
            className={`shrink-0 ${theme.typography.footnote}`}
          >{`${who}  ${clock(entry.at)}`}</span>
        )}
      </div>
      {narrow && (
        <span className={`pl-4 ${theme.typography.footnote}`}>{`${who}  ${clock(entry.at)}`}</span>
      )}
      {entry.actions.length > 0 && (
        <div className="flex flex-row flex-wrap gap-1 pl-4">
          {entry.actions.map((item) => (
            <Button
              key={`${item.actionId}:${item.label}`}
              label={item.label}
              variant="quiet"
              size="compact"
              iconOnly={false}
              tabStop={false}
              onPress={() => run(item.actionId, item.argument)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** The notification center: the history by day, with filters, search and the carried actions. */
export function CenterPanel(props: PanelProps): ReactElement {
  const { theme, config } = useEnvironment();
  const words = config.center;
  const { columns, rows } = useRenderContext().viewport;
  const narrow = useNarrow();
  const entries = useStore(props.history, (value) => value);
  const manual = useStore(props.dnd, (value) => value);
  const [filter, setFilter] = useState<Filter>({
    source: undefined,
    severity: undefined,
    query: "",
  });
  const body = useRef<DirectHandle>(null);
  const shown = applyFilter(entries, filter);
  const listed = shown.slice(0, words.rows);
  const days = groupByDay(listed, Date.now(), words);
  const width = Math.min(words.width, columns - 2);
  const run = (actionId: string, argument: string | undefined): void => {
    props.close();
    if (props.actions.get(actionId) !== undefined) void props.actions.run(actionId, argument);
  };
  const held = quiet(manual, words, new Date());
  const filters = (
    <div className={`flex ${narrow ? "flex-col" : "flex-row"} gap-1`}>
      <Button
        label={`${words.sourceLabel}: ${filter.source === undefined ? words.allSources : sourceName(words, filter.source)}`}
        variant="secondary"
        iconOnly={false}
        tabStop={false}
        onPress={() => setFilter((now) => ({ ...now, source: cycle(SOURCES, now.source) }))}
      />
      <Button
        label={`${words.severityLabel}: ${filter.severity === undefined ? words.allSeverities : filter.severity}`}
        variant="secondary"
        iconOnly={false}
        tabStop={false}
        onPress={() => setFilter((now) => ({ ...now, severity: cycle(SEVERITIES, now.severity) }))}
      />
      {held && <span className="text-warning">{words.dndBadge}</span>}
    </div>
  );
  const footer = (
    <>
      <Button label={words.markRead} icon="success" iconOnly={narrow} onPress={props.markRead} />
      <Button
        label={words.clear}
        icon="danger"
        iconOnly={narrow}
        onPress={() => props.clear(shown.map((entry) => entry.id))}
      />
      <Button
        label={`${words.dndButton}${manual ? " \u2713" : ""}`}
        icon="mode"
        iconOnly={narrow}
        variant={manual ? "primary" : "secondary"}
        onPress={props.toggleDnd}
      />
    </>
  );
  return (
    <ModalSheet
      label={words.title}
      title={words.title}
      onClose={props.close}
      width={width}
      footer={footer}
    >
      <div
        className="flex flex-col gap-1"
        onKeyDown={(event) => {
          if (scrollKey(body.current, event.key)) event.preventDefault();
          else if (event.key === "Enter") event.preventDefault();
        }}
      >
        <SearchField
          label={words.search}
          placeholder={words.search}
          value={filter.query}
          onChange={(query) => setFilter((now) => ({ ...now, query }))}
          autoFocus
          // Esc closes the sheet at once; the field would clear its text first.
          onKeyDown={(event) => {
            if (event.key === "Escape") props.close();
          }}
        />
        {filters}
        <div
          ref={body}
          className="flex flex-col gap-1 overflow-y-auto"
          style={{ maxHeight: `${Math.max(4, rows - (narrow ? 20 : 16))}rem` }}
        >
          {days.length === 0 && <span className="text-subtle">{words.empty}</span>}
          {days.map((day) => (
            <div key={day.label} className="flex flex-col">
              <span className={`${theme.typography.headline} text-ink`}>{day.label}</span>
              {day.entries.map((entry) => (
                <Row key={entry.id} entry={entry} run={run} />
              ))}
            </div>
          ))}
          {shown.length > listed.length && (
            <span className="text-subtle">
              {fill(words.older, { n: shown.length - listed.length })}
            </span>
          )}
        </div>
      </div>
    </ModalSheet>
  );
}
