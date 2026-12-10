import type { ReactElement } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import { useNarrow } from "../../shell/responsive.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { formatElapsed } from "../intent/model.ts";
import { useTicker } from "../ticker.ts";
import type { TurnMeta, TurnMetas } from "./turn-meta.ts";
import { fill } from "../../text/template.ts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The time of a message: the clock (with its date when `dated`), or how long ago, by `turns.timestamps`. */
export function timeText(
  at: number,
  now: number,
  config: SypiConfig["turns"],
  dated = false,
): string {
  if (config.timestamps === "relative") {
    const minutes = Math.floor(Math.max(0, now - at) / 60_000);
    if (minutes < 1) return config.justNow;
    if (minutes < 60) return fill(config.minutesAgo, { n: String(minutes) });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return fill(config.hoursAgo, { n: String(hours) });
    return fill(config.daysAgo, { n: String(Math.floor(hours / 24)) });
  }
  const date = new Date(at);
  const minute = String(date.getMinutes()).padStart(2, "0");
  const day = dated ? `${MONTHS[date.getMonth()]} ${date.getDate()} ` : "";
  if (config.clock === "24h") {
    return `${day}${String(date.getHours()).padStart(2, "0")}:${minute}`;
  }
  const hour = date.getHours() % 12 === 0 ? 12 : date.getHours() % 12;
  return `${day}${hour}:${minute} ${date.getHours() < 12 ? "AM" : "PM"}`;
}

export const tokenText = (tokens: number, config: SypiConfig["turns"]): string =>
  fill(config.tokensLabel, {
    n: tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`,
  });

/** The parts of a header, in order; a reply still running counts its time live (`ticking`). */
export function headerParts(
  meta: TurnMeta,
  role: "user" | "assistant",
  config: SypiConfig,
  now: number,
  ticking: boolean,
  narrow = false,
  /** Leave the time out (`chat.timestampWhen` hover, pointer away). */
  hideTime = false,
): string[] {
  const t = config.turns;
  const parts: string[] = [];
  if (t.timestamps !== "off" && !hideTime) {
    parts.push(timeText(meta.at, now, t, config.chat.timestampFormat === "date-time"));
  }
  if (role === "user") return parts;
  // The model name is the first to go when the line would wrap on a narrow window.
  if (t.model && !narrow && meta.model !== undefined) parts.push(meta.model);
  if (t.duration) {
    const end = meta.endedAt ?? (ticking ? now : undefined);
    if (end !== undefined && meta.startedAt !== undefined) {
      parts.push(formatElapsed(Math.max(0, end - meta.startedAt), config.intent));
    }
  }
  if (t.tokens && meta.tokens !== undefined) parts.push(tokenText(meta.tokens, t));
  return parts;
}

/** The subtle line of facts beside a role's name; nothing for a message whose time is unknown. */
export function TurnHeader({
  metas,
  id,
  role,
  live,
  lead = true,
  hideTime = false,
}: {
  readonly metas: Store<TurnMetas>;
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly live: boolean;
  /** Beside a name: a separator leads. Alone, as a footnote under a bubble: it does not. */
  readonly lead?: boolean;
  /** The time is left out (`chat.timestampWhen` hover, pointer away). */
  readonly hideTime?: boolean;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const narrow = useNarrow();
  const meta = useStore(metas, (all) => all[id]);
  const ticking = live && meta?.endedAt === undefined && !config.progress.reduceMotion;
  useTicker(ticking && config.turns.duration, config.progress.tickMs);
  if (meta === undefined) return null;
  const parts = headerParts(meta, role, config, Date.now(), ticking, narrow, hideTime);
  if (parts.length === 0) return null;
  return (
    <span className={lead ? `${theme.typography.chrome} text-subtle` : theme.typography.footnote}>
      {lead ? config.turns.separator.replace(/^\s+/u, "") : ""}
      {parts.join(config.turns.separator)}
    </span>
  );
}
