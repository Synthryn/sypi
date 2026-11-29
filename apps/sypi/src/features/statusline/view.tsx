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
import type { SypiConfig } from "../../config/schema.ts";
import { fitSegments, type Placed, type SegmentTone } from "./layout.ts";
import { latestRun, type SegmentData, type SegmentRender, type TonedText } from "./segments.ts";
import { useMinuteTick } from "./minute.ts";
import { useNow } from "../subscription/clock.ts";

/** Cells the bar's own horizontal padding (`px-2`) takes. */
const PADDING = 4;

/** The theme colours of a tone: text on the bar, and a soft fill for a chip. */
const TEXT: Readonly<Record<SegmentTone, string>> = {
  neutral: "",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};
const FILL: Readonly<Record<SegmentTone, string>> = {
  neutral: "bg-raised",
  info: "bg-info-soft text-info",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};

/** The groups and priority a bar lays out; the editor previews staged values through it. */
export type Layout = Pick<SypiConfig["statusline"], "left" | "right" | "priority" | "unlisted">;

export function StatusLine({
  app,
  client,
  layout,
  width,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
  readonly layout?: Layout;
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
  const { viewport } = useRenderContext();
  const terminal = useTerminalEnvironment();
  const now = useNow((appState.subscription?.length ?? 0) > 0, config.subscription.tickMs);
  let minute = false;
  const host = hostSegments(terminal, hostname(), config.environment.sshLabel);
  const data: SegmentData = { app: appState, run, host, theme, config, now };
  const place = (id: string): Placed | undefined => {
    const parts = slots
      .resolve(`statusline.segment.${id}`)
      .map((item) => (item.render as SegmentRender)(data))
      .map((part) =>
        typeof part === "object" && part !== null ? part : { text: part, tone: "neutral" as const },
      )
      .filter((part): part is TonedText => typeof part.text === "string" && part.text !== "");
    if (parts.some((part) => part.refresh === "minute")) minute = true;
    const tone = config.statusline.tones
      ? parts.find((part) => part.tone !== "neutral")?.tone
      : undefined;
    return parts.length === 0
      ? undefined
      : {
          id,
          text: parts.map((part) => part.text).join(" "),
          ...(tone === undefined ? {} : { tone }),
        };
  };
  const group = (ids: readonly string[]): Placed[] =>
    ids.map(place).filter((item): item is Placed => item !== undefined);

  const { chips } = config.statusline;
  // A chip is its text between a cell of padding each side, with a cell between chips.
  const separator = chips ? "   " : config.statusline.separator;
  const { priority, left, right, unlisted } = layout ?? config.statusline;
  const extra = slots
    .contributedUnder("statusline.segment.")
    .map((slot) => slot.slice("statusline.segment.".length))
    .filter((id) => !left.includes(id) && !right.includes(id));
  const fit = fitSegments(
    group(unlisted === "left" ? [...left, ...extra] : left),
    group(unlisted === "right" ? [...right, ...extra] : right),
    priority,
    separator,
    (width ?? viewport.columns) - PADDING - (chips ? 4 : 0),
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
    <div className={`flex flex-row bg-surface px-2 ${theme.typography.chrome} text-subtle`}>
      {draw(fit.left)}
      <div className="flex-1" />
      {draw(fit.right)}
    </div>
  );
}
