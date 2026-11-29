import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { TerminalSurface, useRenderContext, type DirectHandle } from "sytui";
import { defaultCatalog } from "../../actions/defaults.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import { panesBeside } from "../../shell/responsive.ts";
import { Slot } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../session-commands/model.ts";
import { Button, IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Card } from "../../ui/surfaces.tsx";
import { PANE_ESCAPE, type PaneHost, type PaneInstance } from "./model.ts";

/** Row of the tab strip plus the border above and below it. */
const CHROME_ROWS = 3;
const MAX_CELLS = 512;
const FOCUS_RETRY_MS = 40;
const MEASURE_MS = 50;
const FOCUS_TRIES = 10;

/** What a `pane.<kind>` slot receives for the pane it draws. */
export interface PaneProps {
  readonly pane: PaneInstance;
  readonly columns: number;
  readonly rows: number;
  readonly active: boolean;
  readonly focusSeq: number;
  readonly host: PaneHost;
  readonly actions: ActionRegistry;
}

/**
 * Takes focus whenever `focusSeq` changes while active. The surface only accepts focus once the
 * child has drawn its first screen, so it asks again for a moment (and no longer, so a click
 * elsewhere is not taken back).
 */
function useTakeFocus(ref: RefObject<DirectHandle | null>, on: boolean, seq: number): () => void {
  const stopped = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!on) return undefined;
    let tries = 0;
    const ask = (): void => {
      tries += 1;
      ref.current?.focus();
      if (tries >= FOCUS_TRIES) clearInterval(timer);
    };
    const timer = setInterval(ask, FOCUS_RETRY_MS);
    stopped.current = () => clearInterval(timer);
    ask();
    return () => clearInterval(timer);
  }, [ref, on, seq]);
  return () => stopped.current?.();
}

/** The default of every `pane.<kind>` slot: the program on a terminal surface, or why it is not there. */
export function PaneTerminal({
  pane,
  columns,
  rows,
  active,
  focusSeq,
  host,
  actions,
}: PaneProps): ReactElement {
  const { config } = useEnvironment();
  const metrics = useMetrics();
  const ref = useRef<DirectHandle>(null);
  const stopAsking = useTakeFocus(
    ref,
    active && pane.unavailable === undefined && pane.exit === undefined,
    focusSeq,
  );
  if (pane.unavailable !== undefined) {
    return (
      <div className="flex flex-col px-2 py-1" style={{ width: `${columns}rem` }}>
        <Card>
          <span className="text-warning break-words">{pane.unavailable}</span>
        </Card>
      </div>
    );
  }
  const escape = defaultCatalog(config).actions.find((a) => a.id === PANE_ESCAPE)?.keys[0];
  const running = pane.exit === undefined;
  // The exit bar holds one row of compact buttons, or a full tap target on touch.
  const exitRows = metrics.touch ? metrics.buttonRows : 1;
  return (
    <div className="flex flex-col">
      <TerminalSurface
        key={`${pane.id}#${pane.run}`}
        ref={ref}
        label={pane.title}
        command={pane.command}
        args={pane.args}
        cwd={pane.cwd}
        columns={columns}
        rows={running ? rows : Math.max(1, rows - exitRows)}
        {...(escape === undefined ? {} : { escapeChord: escape })}
        onEscape={() => {
          stopAsking();
          void actions.run(PANE_ESCAPE);
        }}
        onExit={(exit) => host.exited(pane.id, pane.run, exit)}
      />
      {pane.exit !== undefined && (
        <div className="flex flex-row items-center gap-2 px-2 bg-surface">
          <span className="text-subtle flex-1">
            {fill(config.panes.exited, {
              title: pane.title,
              code: pane.exit.code ?? `signal ${pane.exit.signal ?? "?"}`,
            })}
          </span>
          <Button
            label={config.panes.restartLabel}
            variant="primary"
            size="compact"
            onPress={() => host.restart(pane.id)}
          />
          <IconButton
            icon="close"
            variant="quiet"
            size="compact"
            label={config.panes.closeLabel}
            onPress={() => host.close(pane.id)}
          />
        </div>
      )}
    </div>
  );
}

function Tabs({ host, app }: { host: PaneHost; app: AppStore }): ReactElement {
  const { config, theme } = useEnvironment();
  const state = useStore(host.store, (s) => s);
  const fullscreen = useStore(app, (s) => s.paneFullscreen === true);
  const { gap } = theme.spacing[config.density];
  const metrics = useMetrics();
  const p = config.panes;
  // A dense row on a desktop window, full tap targets on touch.
  const target = `flex flex-row items-center justify-center min-h-[${metrics.touch ? metrics.buttonRows : 1}rem] min-w-[${metrics.minColumns}ch] shrink-0 ${theme.radius.control}`;
  return (
    <div className={`flex flex-row items-center ${gap} px-2 bg-surface ${theme.typography.body}`}>
      {state.panes.map((pane) => (
        <div key={pane.id} className="flex flex-row items-center">
          <button
            className={`${target} px-2 ${pane.id === state.active ? "bg-accent text-on-accent" : "bg-raised text-ink"}`}
            onClick={() => host.activate(pane.id)}
          >
            {pane.title}
          </button>
          <IconButton
            icon="close"
            variant="quiet"
            size="compact"
            label={p.closeLabel}
            onPress={() => host.close(pane.id)}
          />
        </div>
      ))}
      <span className="flex-1" />
      <button className={`${target} text-subtle`} onClick={() => host.toggleFullscreen()}>
        {fullscreen ? p.restoreLabel : p.fullscreenLabel}
      </button>
    </div>
  );
}

/**
 * The `panes` slot: a tab strip and the open panes, one visible. Every pane stays mounted, so
 * switching tabs keeps the programs running; the size passed down is measured from the holder.
 */
export function PaneArea({
  host,
  app,
  actions,
  reservedColumns,
}: {
  readonly host: PaneHost;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  /** Columns the shell gives to the sidebars beside the pane. */
  readonly reservedColumns: number;
}): ReactElement | null {
  const { config } = useEnvironment();
  const state = useStore(host.store, (s) => s);
  const fullscreen = useStore(app, (s) => s.paneFullscreen === true);
  const viewport = useRenderContext().viewport;
  const holder = useRef<DirectHandle>(null);
  const [size, setSize] = useState<{ columns: number; rows: number } | undefined>(undefined);
  const open = state.panes.length > 0;
  // Geometry arrives a commit late and moves with layout, so read it back on a short cadence.
  useEffect(() => {
    if (!open) return undefined;
    const read = (): void => {
      const rect = holder.current?.getRect();
      if (rect === null || rect === undefined) return;
      const columns = Math.min(MAX_CELLS, Math.max(1, rect.width));
      const rows = Math.min(MAX_CELLS, Math.max(1, rect.height));
      setSize((was) => (was?.columns === columns && was.rows === rows ? was : { columns, rows }));
    };
    read();
    const timer = setInterval(read, MEASURE_MS);
    return () => clearInterval(timer);
  }, [open]);
  if (!open) return null;

  const p = config.panes;
  const bottom = !panesBeside(config, viewport.columns);
  const columns = Math.max(
    10,
    Math.min(p.rightColumns, viewport.columns - reservedColumns - p.minMainColumns),
  );
  const rows = Math.max(1, Math.min(p.bottomRows, viewport.rows - p.minMainRows - CHROME_ROWS));
  const shape = fullscreen
    ? "flex-1 min-w-0 min-h-0"
    : bottom
      ? `shrink-0 w-full h-[${rows + CHROME_ROWS}rem]`
      : `shrink min-w-[12ch] min-h-0 w-[${columns + 2}ch]`;
  return (
    <div className={`flex flex-col border border-border bg-surface ${shape}`}>
      <Tabs host={host} app={app} />
      <div className="flex-1 min-h-0 min-w-0 overflow-hidden" ref={holder}>
        {size !== undefined &&
          state.panes.map((pane) => (
            <div key={pane.id} className={pane.id === state.active ? "flex flex-col" : "hidden"}>
              <Slot
                id={`pane.${pane.kind}`}
                props={
                  {
                    pane,
                    columns: size.columns,
                    rows: size.rows,
                    active: pane.id === state.active,
                    focusSeq: state.focusSeq,
                    host,
                    actions,
                  } satisfies PaneProps
                }
              />
            </div>
          ))}
      </div>
    </div>
  );
}
