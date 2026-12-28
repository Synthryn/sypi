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
import { cells } from "../../text/graphemes.ts";

/** Row of the tab strip, its rule, and the border above and below the pane. */
const CHROME_ROWS = 4;
const MAX_CELLS = 512;
/** Fewer program rows than this and a pane opens full screen instead. */
const MIN_PROGRAM_ROWS = 5;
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

/** A button's padding (two) and the gap after it; a tab's close button adds three. */
const BUTTON_CELLS = 3;
const TAB_CELLS = BUTTON_CELLS + 3;
const STRIP_PAD_CELLS = 4;

function Tabs({
  host,
  app,
  width,
}: {
  host: PaneHost;
  app: AppStore;
  /** Cells the strip has; undefined before the first layout. */
  width: number | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const state = useStore(host.store, (s) => s);
  const fullscreen = useStore(app, (s) => s.paneFullscreen === true);
  const p = config.panes;
  const fullscreenKey = useShortcut(PANES_FULLSCREEN) ?? formatChord("alt+shift+f");
  const fullscreenText = fullscreen ? p.restoreLabel : p.fullscreenLabel;
  // Narrowing order: the key hint, then the other tabs (a count cycles them), then the button's words.
  const tabCells = (panes: typeof state.panes): number =>
    panes.reduce((sum, pane) => sum + cells(pane.title) + TAB_CELLS, 0) +
    // The strip's own side padding and the gaps between its parts take room too.
    STRIP_PAD_CELLS +
    panes.length +
    1;
  const labelled = cells(fullscreenText) + BUTTON_CELLS + 2;
  const room = width ?? Infinity;
  const showChord =
    columns >= config.responsive.narrowColumns &&
    tabCells(state.panes) + labelled + cells(fullscreenKey) + BUTTON_CELLS <= room;
  const compact = state.panes.length > 1 && tabCells(state.panes) + labelled > room;
  // Compact: one tab, the active one, with how many wait behind it; pressing it shows the next.
  const rest = compact ? ` +${state.panes.length - 1}` : "";
  const shown = compact
    ? state.panes
        .filter((pane) => pane.id === state.active)
        .map((pane) => ({ ...pane, title: pane.title + rest }))
    : state.panes;
  const iconOnly = tabCells(shown) + labelled > room;
  return (
    <div
      data-testid="pane-tabs"
      className={`flex flex-row items-center border-b border-hair ${iconOnly ? "" : `${gap(1)} ${px(2)}`} bg-surface ${theme.typography.body}`}
    >
      {shown.map((pane) => (
        <div key={pane.id} className="flex flex-row items-center">
          <Button
            testId={`pane-tab-${pane.id}`}
            label={pane.title}
            variant={pane.id === state.active ? "primary" : "secondary"}
            size="compact"
            onPress={() => (compact ? host.next() : host.activate(pane.id))}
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
        {iconOnly ? (
          <IconButton
            testId="pane-fullscreen"
            label={fullscreenText}
            icon="fullscreen"
            variant="quiet"
            size="compact"
            onPress={() => host.toggleFullscreen()}
          />
        ) : (
          <Button
            testId="pane-fullscreen"
            label={fullscreenText}
            icon="fullscreen"
            iconOnly={false}
            variant="quiet"
            size="compact"
            onPress={() => host.toggleFullscreen()}
          />
        )}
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
  // Judged once per opening, on the rows the holder really got: a restore afterwards stands.
  const judged = useRef(false);
  useEffect(() => {
    if (!open) judged.current = false;
  }, [open]);
  const measured = ({ contentRect }: DirectLayoutEvent): void => {
    const width = Math.min(MAX_CELLS, Math.max(1, contentRect.width));
    const height = Math.min(MAX_CELLS, Math.max(1, contentRect.height));
    if (!judged.current) {
      judged.current = true;
      if (height < MIN_PROGRAM_ROWS && !fullscreen) host.toggleFullscreen();
    }
    setSize((was) =>
      was?.columns === width && was.rows === height ? was : { columns: width, rows: height },
    );
  };
  const p = config.panes;
  const bottom = !panesBeside(config, viewport.columns);
  if (!open) return null;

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
      <Tabs host={host} app={app} width={size?.columns} />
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
