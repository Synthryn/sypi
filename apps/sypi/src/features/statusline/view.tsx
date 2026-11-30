import { Prose } from "../../text/prose.tsx";
import { useSyncExternalStore, type ReactElement } from "react";
import { hostname } from "node:os";
import { useRenderContext } from "sytui";
import { hostSegments, useTerminalEnvironment } from "../environment/host.ts";
import { useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { StatuslineConfig } from "../../config/domains/statusline.ts";
import { fitSegments, type Placed, type SegmentTone } from "./layout.ts";
import { latestRun, type SegmentData, type SegmentRender, type TonedText } from "./segments.ts";
import { useMinuteTick } from "./minute.ts";
import { useNow } from "../subscription/clock.ts";
import { focusEnd } from "./focus.ts";

/** Horizontal padding of the bar by `density`: the cells at each end and the class that draws them. */
const PADDING = {
  compact: [1, "px-1"],
  comfortable: [2, "px-2"],
  spacious: [3, "px-3"],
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
  neutral: "bg-raised",
  accent: "bg-raised text-accent",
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
  const { theme, config } = useEnvironment();
  const slots = useSlots();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("statusline"),
  );
  const appState = useStore(app, (state) => state);
  const run = useStore(client, latestRun);
  useStore(focusEnd, (end) => end);
  const { viewport } = useRenderContext();
  const terminal = useTerminalEnvironment();
  const now = useNow((appState.subscription?.length ?? 0) > 0, config.subscription.tickMs);
  let minute = false;
  const host = hostSegments(terminal, hostname(), config.environment.sshLabel);
  const data: SegmentData = { app: appState, run, host, theme, config, now };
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
    return {
      id,
      text: `${icon === undefined ? "" : `${icon} `}${parts.map((part) => part.text).join(" ")}`,
      ...(tone === undefined ? {} : { tone }),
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
  const [fitLeft = [], fitCenter = [], fitRight = []] = fitSegments(
    [
      group(sc.unlisted === "left" ? [...left, ...extra] : left),
      group(center),
      group(sc.unlisted === "right" ? [...right, ...extra] : right),
    ],
    sc.priority,
    separator,
    columns - 2 * pad - (chips ? 4 : 0),
  );
  useMinuteTick(minute);
  const draw = (items: readonly Placed[]): ReactElement =>
    chips ? (
      <div className="flex flex-row gap-1">
        {items.map((item) => (
          <div
            key={item.id}
            className={`${FILL[item.tone ?? "neutral"]} px-1 ${theme.radius.control}`}
          >
            <Prose text={item.text} />
          </div>
        ))}
      </div>
    ) : items.some((item) => item.tone !== undefined) ? (
      <div className="flex flex-row">
        {items.map((item, at) => (
          <div key={item.id} className={`flex flex-row ${TEXT[item.tone ?? "neutral"]}`}>
            {at > 0 && <Prose text={separator} />}
            <Prose text={item.text} />
          </div>
        ))}
      </div>
    ) : (
      <Prose text={items.map((item) => item.text).join(separator)} />
    );
  return (
    <div className={`flex flex-row bg-surface ${padClass} ${theme.typography.chrome} text-subtle`}>
      {draw(fitLeft)}
      <div className="flex-1" />
      {fitCenter.length > 0 && (
        <>
          {draw(fitCenter)}
          <div className="flex-1" />
        </>
      )}
      {draw(fitRight)}
    </div>
  );
}
