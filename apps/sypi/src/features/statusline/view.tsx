import { Prose } from "../../text/prose.tsx";
import { useEffect, useRef, useSyncExternalStore, type ReactElement } from "react";
import { hostname } from "node:os";
import { useRenderContext } from "sytui";
import { hostSegments, isRemote, useTerminalEnvironment } from "../environment/host.ts";
import { useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { StatusDot, gap, px, useMetrics } from "../../ui/index.ts";
import type { StatuslineConfig } from "../../config/domains/statusline.ts";
import {
  centres,
  fitSegments,
  PRESS_PAD,
  TOUCH_PRESS_PAD,
  type Placed,
  type PlacedDot,
  type SegmentTone,
} from "./layout.ts";
import {
  ACTION_OF,
  latestRun,
  type SegmentData,
  type SegmentRender,
  type TonedText,
} from "./segments.ts";
import { press } from "./press.tsx";
import { useMinuteTick } from "./minute.ts";
import { useNow } from "../subscription/clock.ts";
import { focusEnd } from "./focus.ts";
import { probes } from "./probes.ts";
import { placement, separatorOf } from "./placement.ts";
import { graphemes } from "../../text/graphemes.ts";

/** Horizontal padding of the bar by `density`: the cells at each end and the class that draws them. */
const PADDING = {
  compact: [1, px(1)],
  comfortable: [2, px(2)],
  spacious: [3, px(3)],
} as const;

/** Segments that read the runtime's answer: a placeholder until it connects. */
const WAITS_FOR_RUNTIME: ReadonlySet<string> = new Set(["profile", "workspace", "model"]);

/** Segments drawn in the bar's quiet colour when they carry no tone; the rest are full-strength text, as in the web mockup. */
const QUIET_SEGMENTS: ReadonlySet<string> = new Set([
  "host",
  "theme",
  "version",
  "versions",
  "load",
  "clock",
  "battery",
  "privacy",
  "profile",
]);

const OVERFLOW_ACTIONS: readonly string[] = ["extensions.open", "plugins.open", "palette.open"];

/** The theme colours of a tone: text on the bar, and a soft fill for a chip. */
export const TEXT: Readonly<Record<SegmentTone, string>> = {
  neutral: "",
  accent: "text-accent",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};
const FILL: Readonly<Record<SegmentTone, string>> = {
  // Inset (canvas) so a chip never melts into the raised composer above the bar, in dark or light.
  neutral: "bg-canvas text-ink",
  accent: "bg-canvas text-accent",
  info: "bg-info-soft text-info",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};

const own = (item: Placed) => ({
  ...(item.color === undefined ? {} : { color: item.color }),
  ...(item.fill === undefined ? {} : { backgroundColor: item.fill }),
});

function dotFor(id: string, connected: boolean, run: SegmentData["run"]): PlacedDot | undefined {
  if (id === "runtime") {
    return { tone: connected ? "success" : "muted", pulse: false };
  }
  if (id === "run") {
    if (run === "running") return { tone: "accent", pulse: true };
    if (run === "failed") return { tone: "danger", pulse: false };
    return undefined;
  }
  return undefined;
}

function segmentBody(item: Placed, className = ""): ReactElement {
  return (
    <div
      className={`flex flex-row items-center ${item.dot === undefined ? "" : gap(1)} ${className}`}
      style={own(item)}
    >
      {item.dot === undefined ? null : (
        <StatusDot
          tone={item.dot.tone}
          pulse={item.dot.pulse}
          testId={`statusline-dot-${item.id}`}
        />
      )}
      <Prose text={item.text} />
    </div>
  );
}

/** Ids of the chips that stand for segments cut for room. */
const OVERFLOW_ID = "__plugin-overflow__";
const CORE_OVERFLOW_ID = "__core-overflow__";

export function StatusLine({
  app,
  client,
  settings,
  width,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
  /** The status line settings to draw; the editor previews staged values through it. */
  readonly settings?: StatuslineConfig;
  /** Columns the bar has when it is not the window's width: a preview inside a page fits to its own room. */
  readonly width?: number;
}): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const slots = useSlots();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("statusline"),
  );
  const appState = useStore(app, (state) => state);
  const run = useStore(client, latestRun);
  useStore(focusEnd, (end) => end);
  const readings = useStore(probes.readings, (all) => all);
  const answered = useStore(probes.answered, (all) => all);
  const owner = useRef(Symbol("statusline")).current;
  const { viewport } = useRenderContext();
  const { touch } = useMetrics();
  const terminal = useTerminalEnvironment();
  const now = useNow((appState.subscription?.length ?? 0) > 0, config.subscription.tickMs);
  let minute = false;
  const machine = hostname();
  // Over SSH the label already names this machine; otherwise the segment starts with it.
  const host = [
    ...(isRemote(terminal) ? [] : [machine.split(".")[0] ?? machine]),
    ...hostSegments(terminal, machine, config.environment.sshLabel),
  ];
  const data: SegmentData = { app: appState, run, host, theme, config, now, readings };
  const sc = settings ?? config.statusline;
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
    if (parts.length === 0) {
      // Nothing to show yet only because it is still being read: hold its place so the bar paints at once.
      const waiting =
        (appState.runtime === undefined && WAITS_FOR_RUNTIME.has(id)) ||
        probes.waiting(id, answered);
      return waiting ? { id, text: sc.ellipsis } : undefined;
    }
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
    const dot = dotFor(id, appState.runtime !== undefined, run);
    return {
      id,
      text: `${icon === undefined ? "" : `${icon} `}${parts.map((part) => part.text).join(" ")}`,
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
  const side = (settings === undefined ? placement(sc, columns) : sc.position) === "side";
  const [pad, padClass] = PADDING[sc.density];
  const narrow =
    columns < sc.narrowBelow &&
    sc.narrowLeft.length + sc.narrowCenter.length + sc.narrowRight.length > 0;
  const lists = narrow
    ? [sc.narrowLeft, sc.narrowCenter, sc.narrowRight]
    : [sc.left, sc.center, sc.right];
  const [left = [], center = [], right = []] = lists;
  const extra = slots
    .contributedUnder("statusline.segment.")
    .map((slot) => slot.slice("statusline.segment.".length))
    .filter((id) => !lists.some((ids) => ids.includes(id)) && !sc.minimalSegments.includes(id));
  const pressPad = touch ? TOUCH_PRESS_PAD : PRESS_PAD;
  const room = columns - 2 * pad - (chips ? 4 : 0);

  const leftItems = group(sc.unlisted === "left" ? [...left, ...extra] : left);
  const centerItems = group(center);
  const rightItems = group(sc.unlisted === "right" ? [...right, ...extra] : right);

  const extraSet = new Set(extra);
  const extraPlacedCount = [...leftItems, ...rightItems].filter((item) =>
    extraSet.has(item.id),
  ).length;

  let fit = fitSegments(
    [leftItems, centerItems, rightItems],
    sc.priority,
    separator,
    room,
    // Wide bars keep the centre in the middle and the sides give way; a phone's flow side by side.
    columns >= sc.narrowBelow,
    pressPad,
  );

  // When unlisted plugin segments are clipped on a narrow width, surface a `+N more` overflow chip.
  const keptExtraCount = fit.flat().filter((item) => extraSet.has(item.id)).length;
  let hiddenPlugins = sc.unlisted === "hidden" ? 0 : Math.max(0, extraPlacedCount - keptExtraCount);
  if (hiddenPlugins > 0) {
    const overflowAction = OVERFLOW_ACTIONS.find((id) => actions.get(id) !== undefined);
    const overflowReserve =
      graphemes(`+${hiddenPlugins} more`).length +
      graphemes(separator).length +
      (overflowAction === undefined ? 0 : pressPad);
    if (room > overflowReserve + 4) {
      fit = fitSegments(
        [leftItems, centerItems, rightItems],
        sc.priority,
        separator,
        room - overflowReserve,
        columns >= sc.narrowBelow,
        pressPad,
      );
      const afterExtra = fit.flat().filter((item) => extraSet.has(item.id)).length;
      hiddenPlugins = Math.max(0, extraPlacedCount - afterExtra);
      if (hiddenPlugins > 0) {
        const overflowItem: Placed = {
          id: OVERFLOW_ID,
          text: `+${hiddenPlugins} more`,
          tone: "accent",
          ...(overflowAction === undefined ? {} : { action: overflowAction }),
        };
        const target = sc.unlisted === "left" ? 0 : 2;
        fit = fit.map((items, index) => (index === target ? [...items, overflowItem] : items));
      }
    }
  }

  // Listed segments the width pushed out: a quiet `…` ends the bar, like the web mockup.
  const placed = [...leftItems, ...centerItems, ...rightItems].filter(
    (item) => !extraSet.has(item.id),
  );
  const keptCore = fit.flat().filter((item) => !extraSet.has(item.id) && item.id !== OVERFLOW_ID);
  if (placed.length > keptCore.length && !fit.flat().some((item) => item.id === OVERFLOW_ID)) {
    fit = fitSegments(
      [leftItems, centerItems, rightItems],
      sc.priority,
      separator,
      room - graphemes(separator).length - graphemes(sc.ellipsis).length,
      columns >= sc.narrowBelow,
      pressPad,
    );
    fit = fit.map((items, index) =>
      index === 2 ? [...items, { id: CORE_OVERFLOW_ID, text: sc.ellipsis }] : items,
    );
  }

  const [fitLeft = [], fitCenter = [], fitRight = []] = fit;
  const tick = useMinuteTick(minute);
  // The machine segments read only while listed, and load and battery again at each minute.
  const listed = lists.flat().join(",");
  useEffect(() => {
    probes.show(owner, listed.split(","));
    return () => probes.show(owner, []);
  }, [owner, listed]);
  useEffect(() => probes.refresh(), [tick]);
  const tint = (item: Placed): string =>
    item.color !== undefined
      ? ""
      : item.tone !== undefined && item.tone !== "neutral"
        ? TEXT[item.tone]
        : QUIET_SEGMENTS.has(item.id)
          ? "text-subtle"
          : "text-ink";
  const draw = (items: readonly Placed[]): ReactElement =>
    chips ? (
      <div className="flex flex-row items-center gap-1">
        {items.map((item) => {
          const look = `${FILL[item.tone ?? "neutral"]} px-chip-x rounded-chip`;
          // Only a segment that does something is a filled chip; the rest read as plain text.
          return item.action === undefined ? (
            <div key={item.id} className={`${tint(item)} px-chip-x`}>
              {segmentBody(item)}
            </div>
          ) : (
            press(item, look, segmentBody(item))
          );
        })}
      </div>
    ) : items.some(
        (item) =>
          item.tone !== undefined ||
          item.action !== undefined ||
          item.color !== undefined ||
          item.fill !== undefined ||
          item.dot !== undefined,
      ) ? (
      <div className="flex flex-row items-center">
        {items.map((item, at) => (
          <div key={item.id} className="flex flex-row items-center">
            {at > 0 && <Prose text={separator} className="shrink-0" />}
            {press(item, `${tint(item)} ${touch ? "px-1" : ""}`, segmentBody(item, tint(item)))}
          </div>
        ))}
      </div>
    ) : (
      <Prose text={items.map((item) => item.text).join(separator)} />
    );
  const barStyle = {
    ...(sc.foreground === "" ? {} : { color: sc.foreground }),
    ...(sc.background === "" || sc.transparent ? {} : { backgroundColor: sc.background }),
  };
  const ground = sc.transparent || sc.background !== "" ? "" : "bg-canvas ";
  const barClass = `${ground}${padClass} ${theme.typography.chrome} text-subtle`;
  if (side) {
    const cut = sc.sideWidth - 2 * pad - (chips ? 4 : 0);
    const rows = [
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
  return (
    <div className={`flex flex-row items-center ${barClass}`} style={barStyle}>
      {centres(fit, separator, room, pressPad) ? (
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
          <div className="flex-1" />
          {fitCenter.length > 0 && (
            <>
              {draw(fitCenter)}
              <div className="flex-1" />
            </>
          )}
          {draw(fitRight)}
        </>
      )}
    </div>
  );
}

/** `text` cut to `max` cells with `ellipsis` as the last one(s). */
function clip(text: string, max: number, ellipsis: string): string {
  const cells = graphemes(text);
  if (cells.length <= max) return text;
  return `${cells.slice(0, Math.max(1, max - graphemes(ellipsis).length)).join("")}${ellipsis}`;
}
