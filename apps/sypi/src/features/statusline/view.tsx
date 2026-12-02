import { Prose } from "../../text/prose.tsx";
import { useEffect, useRef, useSyncExternalStore, type ReactElement } from "react";
import { hostname } from "node:os";
import { useRenderContext } from "sytui";
import { hostSegments, useTerminalEnvironment } from "../environment/host.ts";
import { useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { px } from "../../ui/space.ts";
import type { StatuslineConfig } from "../../config/domains/statusline.ts";
import {
  centres,
  fitSegments,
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
import { press } from "./press.tsx";
import { useMinuteTick } from "./minute.ts";
import { useNow } from "../subscription/clock.ts";
import { focusEnd } from "./focus.ts";
import { probes } from "./probes.ts";

/** Horizontal padding of the bar by `density`: the cells at each end and the class that draws them. */
const PADDING = {
  compact: [1, px(1)],
  comfortable: [2, px(2)],
  spacious: [3, px(3)],
} as const;

/** The theme colours of a tone: text on the bar, and a soft fill for a chip. */
const TEXT: Readonly<Record<SegmentTone, string>> = {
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
  const owner = useRef(Symbol("statusline")).current;
  const { viewport } = useRenderContext();
  const { touch } = useMetrics();
  const terminal = useTerminalEnvironment();
  const now = useNow((appState.subscription?.length ?? 0) > 0, config.subscription.tickMs);
  let minute = false;
  const host = hostSegments(terminal, hostname(), config.environment.sshLabel);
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
    if (parts.length === 0) return undefined;
    const asked = parts.find((part) => part.tone !== "neutral")?.tone;
    const tone = (sc.segmentTones[id] as SegmentTone | undefined) ?? (sc.tones ? asked : undefined);
    const icon = sc.segmentIcons[id];
    const named = parts.find((part) => part.action !== undefined)?.action ?? ACTION_OF[id];
    const action = named !== undefined && actions.get(named) !== undefined ? named : undefined;
    return {
      id,
      text: `${icon === undefined ? "" : `${icon} `}${parts.map((part) => part.text).join(" ")}`,
      ...(tone === undefined ? {} : { tone }),
      ...(action === undefined ? {} : { action }),
    };
  };
  const group = (ids: readonly string[]): Placed[] =>
    ids.map(place).filter((item): item is Placed => item !== undefined);

  const { chips } = sc;
  // A chip is its text between a cell of padding each side, with a cell between chips.
  const separator = chips ? "   " : sc.separator;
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
    .filter((id) => !lists.some((ids) => ids.includes(id)));
  const pressPad = touch ? TOUCH_PRESS_PAD : PRESS_PAD;
  const room = columns - 2 * pad - (chips ? 4 : 0);
  const fit = fitSegments(
    [
      group(sc.unlisted === "left" ? [...left, ...extra] : left),
      group(center),
      group(sc.unlisted === "right" ? [...right, ...extra] : right),
    ],
    sc.priority,
    separator,
    room,
    // Wide bars keep the centre in the middle and the sides give way; a phone's flow side by side.
    columns >= sc.narrowBelow,
    pressPad,
  );
  const [fitLeft = [], fitCenter = [], fitRight = []] = fit;
  const tick = useMinuteTick(minute);
  // The machine segments read only while listed, and load and battery again at each minute.
  const listed = lists.flat().join(",");
  useEffect(() => {
    probes.show(owner, listed.split(","));
    return () => probes.show(owner, []);
  }, [owner, listed]);
  useEffect(() => probes.refresh(), [tick]);
  const draw = (items: readonly Placed[]): ReactElement =>
    chips ? (
      <div className="flex flex-row items-center gap-1">
        {items.map((item) => {
          const look = `${FILL[item.tone ?? "neutral"]} px-chip-x rounded-chip`;
          return item.action === undefined ? (
            <div key={item.id} className={look}>
              <Prose text={item.text} />
            </div>
          ) : (
            press(item, look, <Prose text={item.text} />)
          );
        })}
      </div>
    ) : items.some((item) => item.tone !== undefined || item.action !== undefined) ? (
      <div className="flex flex-row items-center">
        {items.map((item, at) => (
          <div key={item.id} className="flex flex-row items-center">
            {at > 0 && <Prose text={separator} className="shrink-0" />}
            {press(
              item,
              `${TEXT[item.tone ?? "neutral"]} px-1`,
              <div className={TEXT[item.tone ?? "neutral"]}>
                <Prose text={item.text} />
              </div>,
            )}
          </div>
        ))}
      </div>
    ) : (
      <Prose text={items.map((item) => item.text).join(separator)} />
    );
  return (
    <div
      className={`flex flex-row items-center ${sc.transparent ? "" : "bg-canvas "}${padClass} ${theme.typography.chrome} text-subtle`}
    >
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
