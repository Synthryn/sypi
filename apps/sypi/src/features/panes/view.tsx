import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import {
  TerminalSurface,
  useRenderContext,
  type DirectHandle,
  type DirectLayoutEvent,
} from "@synthryn/sytui";
import { shippedCatalog } from "../../actions/defaults.ts";
import type { ActionRegistry } from "../../actions/registry.ts";
import { panesBeside } from "../../shell/responsive.ts";
import { Slot } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Button,
  Card,
  IconButton,
  formatChord,
  gap,
  px,
  useMetrics,
  useShortcut,
} from "../../ui/index.ts";
import { PANES_FULLSCREEN, PANE_ESCAPE, type PaneHost, type PaneInstance } from "./model.ts";
import { fill } from "../../text/template.ts";

/** Row of the tab strip, its rule, and the border above and below the pane. */
const CHROME_ROWS = 4;
const MAX_CELLS = 512;
const FOCUS_RETRY_MS = 40;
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
  const escape = shippedCatalog(config).actions.find((a) => a.id === PANE_ESCAPE)?.keys[0];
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
        onExit={(exit) => {
          // A program that ends at once: the next ask would take focus back from the composer.
          stopAsking();
          host.exited(pane.id, pane.run, exit);
        }}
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
  const { columns } = useRenderContext().viewport;
  const state = useStore(host.store, (s) => s);
  const fullscreen = useStore(app, (s) => s.paneFullscreen === true);
  const p = config.panes;
  const fullscreenKey = useShortcut(PANES_FULLSCREEN) ?? formatChord("alt+shift+f");
  const showChord = columns >= config.responsive.narrowColumns;
  return (
    <div
      data-testid="pane-tabs"
      className={`flex flex-row items-center border-b border-hair ${gap(1)} ${px(2)} bg-surface ${theme.typography.body}`}
    >
      {state.panes.map((pane) => (
        <div key={pane.id} className="flex flex-row items-center">
          <Button
            testId={`pane-tab-${pane.id}`}
            label={pane.title}
            variant={pane.id === state.active ? "primary" : "secondary"}
            size="compact"
            onPress={() => host.activate(pane.id)}
          />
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
      <div className={`flex flex-row items-center shrink-0 ${gap(1)}`}>
        <Button
          testId="pane-fullscreen"
          label={fullscreen ? p.restoreLabel : p.fullscreenLabel}
          icon="fullscreen"
          iconOnly={false}
          variant="quiet"
          size="compact"
          onPress={() => host.toggleFullscreen()}
        />
        {showChord && (
          <span className={`shrink-0 ${theme.typography.mono} ${theme.typography.footnote}`}>
            {fullscreenKey}
          </span>
        )}
      </div>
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
  const [size, setSize] = useState<{ columns: number; rows: number } | undefined>(undefined);
  const open = state.panes.length > 0;
  const measured = ({ contentRect }: DirectLayoutEvent): void => {
    const width = Math.min(MAX_CELLS, Math.max(1, contentRect.width));
    const height = Math.min(MAX_CELLS, Math.max(1, contentRect.height));
    setSize((was) =>
      was?.columns === width && was.rows === height ? was : { columns: width, rows: height },
    );
  };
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
    <div
      className={`flex flex-col ${shape} bg-surface ${fullscreen ? "" : "rounded-card"} border border-border`}
    >
      <Tabs host={host} app={app} />
      <div className="flex-1 min-h-0 min-w-0 overflow-hidden" onLayoutChange={measured}>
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
