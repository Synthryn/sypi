import type { ReactElement } from "react";
import { Prose } from "../../text/prose.tsx";
import { StatusDot, gap, px } from "../../ui/index.ts";
import { METER_CELLS, type Placed, type PlacedDot } from "./layout.ts";
import { contextGaugeTone } from "../../ui/chat.tsx";
import { ProgressBar } from "../../ui/spinner.tsx";
import type { SegmentData } from "./segments.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { press } from "./press.tsx";
import { FILL, QUIET_SEGMENTS, TEXT } from "./tones.ts";

const PADDING = {
  compact: [1, px(1)],
  comfortable: [2, px(2)],
  spacious: [3, px(3)],
} as const;

/** Horizontal padding of the bar: the cells at each end and the class that draws them. `auto` follows the layout density. */
export const barPadding = (
  density: SypiConfig["statusline"]["density"],
  layout: SypiConfig["density"],
) => PADDING[density !== "auto" ? density : layout === "compact" ? "compact" : "comfortable"];

export const OVERFLOW_ACTIONS: readonly string[] = [
  "extensions.open",
  "plugins.open",
  "palette.open",
];

const own = (item: Placed) => ({
  ...(item.color === undefined ? {} : { color: item.color }),
  ...(item.fill === undefined ? {} : { backgroundColor: item.fill }),
});

export function dotFor(
  id: string,
  connected: boolean,
  run: SegmentData["run"],
  asked = false,
): PlacedDot | undefined {
  if (id === "runtime") {
    return { tone: connected ? "success" : "muted", pulse: false };
  }
  if (id === "run") {
    if (run === "running") return { tone: "accent", pulse: !asked };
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
      {item.meter === undefined ? null : (
        <div className="flex flex-row items-center shrink-0 pl-1">
          <ProgressBar
            value={item.meter}
            size="sm"
            width={item.meterCells ?? METER_CELLS}
            tone={meterTone(item.meter)}
            label="Context window"
          />
        </div>
      )}
    </div>
  );
}

const meterTone = (percent: number): "accent" | "warning" | "danger" => {
  const tone = contextGaugeTone(percent);
  return tone === "muted" ? "accent" : tone;
};

/** The text colour of a segment: its own colour, its tone, or quiet/full ink by kind. */
const tint = (item: Placed): string =>
  item.color !== undefined
    ? ""
    : item.tone !== undefined && item.tone !== "neutral"
      ? TEXT[item.tone]
      : QUIET_SEGMENTS.has(item.id)
        ? "text-subtle"
        : "text-ink";

/** Ids of the chips that stand for segments cut for room. */
export const OVERFLOW_ID = "__plugin-overflow__";
export const CORE_OVERFLOW_ID = "__core-overflow__";

/** A group of placed segments: chips, segments with a tone, action, colour, fill or dot each in its own box, or one run of text. */
export function Draw({
  items,
  chips,
  separator,
  touch,
}: {
  readonly items: readonly Placed[];
  readonly chips: boolean;
  readonly separator: string;
  readonly touch: boolean;
}): ReactElement {
  return chips ? (
    <div className={`flex flex-row items-center ${gap(1)}`}>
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
        item.dot !== undefined ||
        item.meter !== undefined,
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
}
