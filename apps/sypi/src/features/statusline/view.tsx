import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from "react";
import { useRenderContext, type DirectLayoutEvent } from "@synthryn/sytui";
import { useHostFacts } from "./host-facts.ts";
import { Gap } from "./gap.tsx";
import { useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { px, useMetrics } from "../../ui/index.ts";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { BRACKET_CELLS, useNoColor } from "../../ui/no-color.ts";
import type { StatuslineConfig } from "../../config/domains/statusline.ts";
import {
  centres,
  clip,
  fitSegments,
  keepingOverHost,
  PRESS_PAD,
  TOUCH_PRESS_PAD,
  type Placed,
  type SegmentTone,
} from "./layout.ts";
import {
  ACTION_OF,
  latestRun,
  type SegmentData,
  type SegmentRender,
  type TonedText,
} from "./segments.ts";
import { useConnection } from "./connection.ts";
import { useMinuteTick } from "./minute.ts";
import { useSecondTick } from "./second.ts";
import { useNow } from "../subscription/clock.ts";
import { selectWaiting } from "../../state/selectors.ts";
import { focusEnd } from "./focus.ts";
import { probes, useProbes } from "./probes.ts";
import { placement, separatorOf } from "./placement.ts";
import { Ruler, useDrawnWidths } from "./ruler.tsx";
import { useProportionalText } from "../../shell/pixel-text.ts";
import { cells as textCells } from "../../text/graphemes.ts";
import { fill as fillTemplate } from "../../text/template.ts";
import {
  CORE_OVERFLOW_ID,
  dotFor,
  Draw,
  OVERFLOW_ACTIONS,
  OVERFLOW_ID,
  barPadding,
} from "./view-parts.tsx";

/** The ruler's key for the separator, which is no segment. */
const SEPARATOR_ID = "__separator__";
/** Cells of the bar beside the context use. */
const CONTEXT_CELLS = 5;

export function StatusLine({
  app,
  client,
  settings,
  width,
  column,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
  /** The status line settings to draw; the editor previews staged values through it. */
  readonly settings?: StatuslineConfig;
  /** Columns the bar has when it is not the window's width: a preview inside a page fits to its own room. */
  readonly width?: number;
  /**
   * The shell's own bar, which fits the room it measures. `true` under a conversation: it starts on
   * the text column while everything fits there, and takes the whole room otherwise, as a page's
   * bar (`false`) always does.
   */
  readonly column?: boolean;
}): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const slots = useSlots();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("statusline"),
  );
  const appState = useStore(app, (state) => state);
  const run = useStore(client, latestRun);
  const answering = useStore(
    client,
    (s) => s.activeSessionId !== undefined && selectWaiting(s, { sessionId: s.activeSessionId }),
  );
  const sessionId = useStore(client, (s) => s.activeSessionId);
  const lost = useStore(client, (s) => s.lost === true);
  useStore(focusEnd, (end) => end);
  const readings = useStore(probes.readings, (all) => all);
  const owner = useRef(Symbol("statusline")).current;
  const { viewport } = useRenderContext();
  const { touch, page } = useMetrics();
  const { columnWidth } = useTranscriptLayout();
  const noColor = useNoColor();
  const now = useNow((appState.subscription?.length ?? 0) > 0, config.subscription.tickMs);
  const proportional = useProportionalText();
  const { widths, report } = useDrawnWidths();
  const drawnCells = (id: string): { cells?: number } => {
    const cells = proportional ? widths.get(id) : undefined;
    return cells === undefined ? {} : { cells };
  };
  let minute = false;
  const host = useHostFacts();
  const data: SegmentData = { app: appState, sessionId, run, host, theme, config, now, readings };
  const sc = settings ?? config.statusline;
  useSecondTick(sc);
  const columns = width ?? viewport.columns;
  const place = (id: string): Placed | undefined => {
    const parts = slots
      .resolve(`statusline.segment.${id}`)
      .map((item) => (item.render as SegmentRender)(data))
      .map((part) =>
        typeof part === "object" && part !== null ? part : { text: part, tone: "neutral" as const },
      )
      .filter((part): part is TonedText => typeof part.text === "string" && part.text !== "");
    if (parts.some((part) => part.refresh === "minute")) minute = true;
    if (parts.length === 0) return undefined;
    const asked = parts.find((part) => part.tone !== "neutral")?.tone;
    const picked = sc.segmentTones[id];
    const hex = picked?.startsWith("#") ? picked : undefined;
    const tone =
      hex === undefined
        ? ((picked as SegmentTone | undefined) ?? (sc.tones ? asked : undefined))
        : undefined;
    const fill = sc.segmentFills[id];
    const icon = sc.segmentIcons[id];
    const named = parts.find((part) => part.action !== undefined)?.action;
    const action = (named === undefined ? (ACTION_OF[id] ?? []) : [named]).find(
      (candidate) => actions.get(candidate) !== undefined,
    );
    const dot = dotFor(id, appState.runtime !== undefined && !lost, run, answering);
    return {
      id,
      text: `${icon === undefined ? "" : `${icon} `}${parts.map((part) => part.text).join(" ")}`,
      ...drawnCells(id),
      ...(tone === undefined ? {} : { tone }),
      ...(action === undefined ? {} : { action }),
      ...(hex === undefined ? {} : { color: hex }),
      ...(fill === undefined ? {} : { fill }),
      ...(dot === undefined ? {} : { dot }),
    };
  };
  const group = (ids: readonly string[]): Placed[] =>
    ids.map(place).filter((item): item is Placed => item !== undefined);

  const { chips } = sc;
  // A chip is its text between a cell of padding each side, with a cell between chips.
  const separator = chips
    ? "   "
    : separatorOf(sc.separatorStyle, sc.separator, config.appearance.ascii);
  const joint = drawnCells(SEPARATOR_ID).cells ?? textCells(separator);
  const side = (settings === undefined ? placement(sc, columns) : sc.position) === "side";
  const [measured, setMeasured] = useState<{ readonly area: number; readonly columns: number }>();
  const measure = (event: DirectLayoutEvent) => {
    const area = event.contentRect.width;
    if (area > 0) setMeasured({ area, columns: viewport.columns });
  };
  // The measure arrives after the window has changed: a window that shrank since takes that much
  // off it at once, or the old, wider bar would wrap for a frame.
  const area =
    measured === undefined
      ? columns
      : measured.area - Math.max(0, measured.columns - viewport.columns);
  const narrow =
    columns < sc.narrowBelow &&
    sc.narrowLeft.length + sc.narrowCenter.length + sc.narrowRight.length > 0;
  const lists = narrow
    ? [sc.narrowLeft, sc.narrowCenter, sc.narrowRight]
    : [sc.left, sc.center, sc.right];
  const [left = [], center = [], right = []] = lists;
  const extra = sc.pluginStatus
    ? slots
        .contributedUnder("statusline.segment.")
        .map((slot) => slot.slice("statusline.segment.".length))
        .filter((id) => !lists.some((ids) => ids.includes(id)))
    : [];
  const pressPad = (touch ? TOUCH_PRESS_PAD : PRESS_PAD) + (noColor ? BRACKET_CELLS : 0);

  const connection: readonly Placed[] = useConnection(
    client,
    side || columns < sc.narrowBelow,
    settings !== undefined,
  ).map((item) => ({ ...item, ...drawnCells(item.id) }));
  const leftItems = [...connection, ...group(sc.unlisted === "left" ? [...left, ...extra] : left)];
  const centerItems = group(center);
  const rightItems = group(sc.unlisted === "right" ? [...right, ...extra] : right);

  const spelled = [leftItems, centerItems, rightItems];
  // Wide bars keep the centre in the middle and the sides give way; a phone's flow side by side.
  const centre = columns >= sc.narrowBelow;
  const fitOf = (all: readonly (readonly Placed[])[], budget: number): Placed[][] =>
    fitSegments(all, sc.priority, joint, budget, centre, pressPad);
  const keepIn = (all: readonly (readonly Placed[])[], budget: number): Placed[][] =>
    keepingOverHost(all, (some) => fitOf(some, budget), sc.hostJoin, sc.ellipsis);
  const chipPad = chips ? 4 : 0;
  const [barPad, barPadClass] = barPadding(sc.density, config.density);
  const barRoom = area - 2 * barPad - chipPad;
  const columnRoom = Math.min(columnWidth, area) - 2 * page - chipPad;
  // The context use has its bar wherever that costs no segment its place.
  const percent = appState.context?.percent;
  const metered = spelled.map((items) =>
    items.map((item) =>
      item.id === "context" && typeof percent === "number"
        ? { ...item, meter: percent, meterCells: CONTEXT_CELLS }
        : item,
    ),
  );
  const meterRoom = column === true ? columnRoom : barRoom;
  const placedIn = (all: readonly (readonly Placed[])[]): number =>
    keepIn(all, meterRoom).flat().length;
  const groups = placedIn(metered) < placedIn(spelled) ? spelled : metered;
  // The text column, unless the whole window holds segments the column would cut.
  const onColumn =
    column === true &&
    fitOf(groups, columnRoom).flat().length >= fitOf(groups, barRoom).flat().length;
  const [pad, padClass] = onColumn ? [page, px(page)] : [barPad, barPadClass];
  const room = onColumn ? columnRoom : barRoom;
  const fitIn = (budget: number): Placed[][] => keepIn(groups, budget);

  const extraSet = new Set(extra);
  const extraPlacedCount = [...leftItems, ...rightItems].filter((item) =>
    extraSet.has(item.id),
  ).length;

  let fit = fitIn(room);

  // When unlisted plugin segments are clipped on a narrow width, surface the overflow chip.
  const keptExtraCount = fit.flat().filter((item) => extraSet.has(item.id)).length;
  const overflowText = (count: number) => fillTemplate(sc.overflowLabel, { count });
  let hiddenPlugins = sc.unlisted === "hidden" ? 0 : Math.max(0, extraPlacedCount - keptExtraCount);
  if (hiddenPlugins > 0) {
    const overflowAction = OVERFLOW_ACTIONS.find((id) => actions.get(id) !== undefined);
    const overflowReserve =
      textCells(overflowText(hiddenPlugins)) +
      joint +
      (overflowAction === undefined ? 0 : pressPad);
    if (room > overflowReserve + 4) {
      fit = fitIn(room - overflowReserve);
      const afterExtra = fit.flat().filter((item) => extraSet.has(item.id)).length;
      hiddenPlugins = Math.max(0, extraPlacedCount - afterExtra);
      if (hiddenPlugins > 0) {
        const overflowItem: Placed = {
          id: OVERFLOW_ID,
          text: overflowText(hiddenPlugins),
          tone: "accent",
          ...(overflowAction === undefined ? {} : { action: overflowAction }),
        };
        const target = sc.unlisted === "left" ? 0 : 2;
        fit = fit.map((items, index) => (index === target ? [...items, overflowItem] : items));
      }
    }
  }

  // Listed segments the width pushed out: a quiet `…` ends the bar.
  const placed = [...leftItems, ...centerItems, ...rightItems].filter(
    (item) => !extraSet.has(item.id),
  );
  const keptCore = fit.flat().filter((item) => !extraSet.has(item.id) && item.id !== OVERFLOW_ID);
  if (placed.length > keptCore.length && !fit.flat().some((item) => item.id === OVERFLOW_ID)) {
    const ellipsis = { id: CORE_OVERFLOW_ID, text: sc.ellipsis, ...drawnCells(CORE_OVERFLOW_ID) };
    // Around a centred group both sides keep the mark's room, or the centre leaves the middle.
    const sides = centre && centerItems.length > 0 ? 2 : 1;
    const marked = fitIn(room - sides * (joint + (ellipsis.cells ?? textCells(sc.ellipsis))));
    // The mark takes only free room: it never costs a segment its place.
    if (marked.flat().length === fit.flat().length)
      fit = marked.map((items, index) => (index === 2 ? [...items, ellipsis] : items));
  }

  const [fitLeft = [], fitCenter = [], fitRight = []] = fit;
  const tick = useMinuteTick(minute);
  // The machine segments read only while listed, and load and battery again at each minute.
  const listed = lists.flat().join(",");
  useProbes(owner, listed, tick);
  // Only the live bar reports; a preview (`settings`) is not what the frame repeats.
  const drawn = (side ? [...leftItems, ...centerItems, ...rightItems] : fit.flat())
    .map((item) => item.id)
    .join(",");
  const live = settings === undefined;
  useEffect(() => {
    if (live) app.set((s) => (s.statusDrawn === drawn ? s : { ...s, statusDrawn: drawn }));
  }, [app, live, drawn]);
  useEffect(
    () => () => {
      if (live) app.set((s) => ({ ...s, statusDrawn: undefined }));
    },
    [app, live],
  );
  const draw = (items: readonly Placed[]): ReactElement => (
    <Draw items={items} chips={chips} separator={separator} touch={touch} />
  );
  const barStyle = {
    ...(sc.foreground === "" ? {} : { color: sc.foreground }),
    ...(sc.background === "" || sc.transparent ? {} : { backgroundColor: sc.background }),
  };
  // The shell's bar is part of the page; a strip of its own would miss the composer's edges.
  const ground =
    column !== undefined || sc.transparent || sc.background !== "" ? "" : "bg-surface ";
  const barClass = `${ground}${padClass} ${theme.typography.chrome} text-subtle`;
  if (side) {
    const cut = sc.sideWidth - 2 * pad - (chips ? 4 : 0);
    const rows = [
      ...connection,
      ...group(sc.unlisted === "left" ? [...sc.left, ...extra] : sc.left),
      ...group(sc.center),
      ...group(sc.unlisted === "right" ? [...sc.right, ...extra] : sc.right),
    ].map((item) => ({
      ...item,
      text: clip(item.text, cut - (item.action === undefined ? 0 : pressPad), sc.ellipsis),
    }));
    return (
      <div
        className={`flex flex-col ${barClass}`}
        style={{ ...barStyle, width: `${sc.sideWidth}ch` }}
      >
        {rows.map((item) => (
          <div key={item.id} className="flex flex-row items-center">
            {draw([item])}
          </div>
        ))}
      </div>
    );
  }
  const bar = (
    <div
      className={`flex flex-row items-center overflow-hidden ${onColumn ? "w-full self-center " : ""}${barClass}`}
      style={onColumn ? { ...barStyle, maxWidth: `${columnWidth}ch` } : barStyle}
    >
      {proportional && (
        <Ruler
          report={report}
          texts={[
            ...leftItems,
            ...centerItems,
            ...rightItems,
            ...(chips ? [] : [{ id: SEPARATOR_ID, text: separator }]),
            { id: CORE_OVERFLOW_ID, text: sc.ellipsis },
          ]}
        />
      )}
      {centres(fit, joint, room, pressPad) ? (
        <>
          <div className="flex flex-row items-center flex-1 min-w-0">{draw(fitLeft)}</div>
          {draw(fitCenter)}
          <div className="flex flex-row items-center flex-1 min-w-0 justify-end">
            {draw(fitRight)}
          </div>
        </>
      ) : (
        <>
          {draw(fitLeft)}
          <Gap gap={sc.gap} />
          {fitCenter.length > 0 && (
            <>
              {draw(fitCenter)}
              <Gap gap={sc.gap} />
            </>
          )}
          {draw(fitRight)}
        </>
      )}
    </div>
  );
  return column === undefined ? (
    bar
  ) : (
    <div className="flex flex-col w-full" onLayoutChange={measure}>
      {bar}
    </div>
  );
}
