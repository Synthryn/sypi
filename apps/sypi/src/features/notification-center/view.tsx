import { useEffect, useRef, useState, type ReactElement } from "react";
import { Dialog, Modal, ModalOverlay, TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useStore, type Store } from "../../state/store.ts";
import { Prose } from "../../text/prose.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../todos/model.ts";
import type { ToastTone } from "../toasts/hub.ts";
import { useNarrow } from "../../shell/responsive.ts";
import { Button } from "../ui.tsx";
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
        {!narrow && <span className="shrink-0 text-subtle">{`${who}  ${clock(entry.at)}`}</span>}
      </div>
      {narrow && <span className="pl-4 text-subtle">{`${who}  ${clock(entry.at)}`}</span>}
      {entry.actions.length > 0 && (
        <div className="flex flex-row flex-wrap gap-1 pl-4">
          {entry.actions.map((item) => (
            <Button
              key={`${item.actionId}:${item.label}`}
              kind="ghost"
              tab={false}
              onClick={() => run(item.actionId, item.argument)}
            >
              {item.label}
            </Button>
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
  const entries = useStore(props.history, (value) => value);
  const manual = useStore(props.dnd, (value) => value);
  const [filter, setFilter] = useState<Filter>({
    source: undefined,
    severity: undefined,
    query: "",
  });
  const field = useRef<DirectHandle>(null);
  const body = useRef<DirectHandle>(null);
  useEffect(() => field.current?.focus(), []);
  const shown = applyFilter(entries, filter);
  const listed = shown.slice(0, words.rows);
  const days = groupByDay(listed, Date.now(), words);
  const width = Math.min(words.width, columns - 4);
  const run = (actionId: string, argument: string | undefined): void => {
    props.close();
    if (props.actions.get(actionId) !== undefined) void props.actions.run(actionId, argument);
  };
  const scroll = (key: string): void => {
    const box = body.current;
    const at = box?.getScroll();
    const rect = box?.getRect();
    if (!box || !at || !rect) return;
    const page = Math.max(1, rect.height - 1);
    const step =
      key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : key === "PageDown" ? page : -page;
    box.scrollTo(Math.max(0, at.offset.row + step), { smooth: false });
  };
  const held = quiet(manual, words, new Date());
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && props.close()}>
      <Modal className={`bg-surface border border-border ${theme.radius.dialog}`}>
        <Dialog
          aria-label={words.title}
          className={`flex flex-col gap-1 px-3 py-1 ${theme.typography.body}`}
          style={{ width: `${width}ch` }}
        >
          <div className="flex flex-row gap-2">
            <span
              className={`flex-1 ${theme.typography.title} ${theme.typography.strong} text-ink`}
            >
              {words.title}
            </span>
            {held && <span className="text-warning">{words.dndBadge}</span>}
          </div>
          <div className={`px-2 bg-raised ${theme.radius.control}`} style={{ height: "1rem" }}>
            <TextArea
              ref={field}
              className="h-full w-full text-ink"
              placeholder={words.search}
              value={filter.query}
              onChange={(query) => setFilter((now) => ({ ...now, query }))}
              onKeyDown={(event) => {
                const key = event.key;
                if (key === "Escape") props.close();
                else if (key === "Enter") event.preventDefault();
                else if (["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(key)) {
                  event.preventDefault();
                  scroll(key);
                }
              }}
            />
          </div>
          <div className="flex flex-row flex-wrap gap-x-2">
            <Button
              tab={false}
              onClick={() => setFilter((now) => ({ ...now, source: cycle(SOURCES, now.source) }))}
            >
              {`${words.sourceLabel}: ${filter.source === undefined ? words.allSources : sourceName(words, filter.source)}`}
            </Button>
            <Button
              tab={false}
              onClick={() =>
                setFilter((now) => ({ ...now, severity: cycle(SEVERITIES, now.severity) }))
              }
            >
              {`${words.severityLabel}: ${filter.severity === undefined ? words.allSeverities : filter.severity}`}
            </Button>
          </div>
          <div
            ref={body}
            className="flex flex-col gap-1 overflow-y-auto"
            style={{ maxHeight: `${Math.max(4, rows - 11)}rem` }}
          >
            {days.length === 0 && <span className="text-subtle">{words.empty}</span>}
            {days.map((day) => (
              <div key={day.label} className="flex flex-col">
                <span className={`text-accent ${theme.typography.strong}`}>{day.label}</span>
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
          <div className="flex flex-row flex-wrap gap-x-2">
            <Button onClick={props.markRead}>{words.markRead}</Button>
            <Button onClick={() => props.clear(shown.map((entry) => entry.id))}>
              {words.clear}
            </Button>
            <Button onClick={props.toggleDnd}>
              {`${words.dndButton}${manual ? " \u2713" : ""}`}
            </Button>
            <Button onClick={props.close}>{words.close}</Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
