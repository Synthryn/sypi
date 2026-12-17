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
import { clockText } from "../../text/clock.ts";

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
  const day = dated ? `${MONTHS[date.getMonth()]} ${date.getDate()} ` : "";
  return `${day}${clockText(at, config.clock)}`;
}

export const tokenText = (tokens: number, config: SypiConfig["turns"]): string =>
  fill(config.tokensLabel, {
    n: tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`,
  });

/** A header's facts in order (a user's name, or a reply's model, duration and tokens) and its time of day, which sits last. A reply still running counts its time live (`ticking`). */
export function headerParts(
  meta: TurnMeta,
  role: "user" | "assistant",
  config: SypiConfig,
  now: number,
  ticking: boolean,
  narrow = false,
  /** Leave the time out (`chat.timestampWhen` hover, pointer away). */
  hideTime = false,
): { readonly facts: string[]; readonly time: string | undefined } {
  const t = config.turns;
  const parts: string[] = [];
  const time =
    t.timestamps !== "off" && !hideTime && meta.at !== undefined
      ? timeText(meta.at, now, t, config.chat.timestampFormat === "date-time")
      : undefined;
  if (role === "user") {
    const name = config.transcript.userLabel;
    return { facts: name === "" ? [] : [name], time };
  }
  // The model name is the first to go when the line would wrap on a narrow window.
  if (t.model && !narrow && meta.model !== undefined) parts.push(meta.model);
  if (t.duration) {
    const end = meta.endedAt ?? (ticking ? now : undefined);
    if (end !== undefined && meta.startedAt !== undefined) {
      parts.push(formatElapsed(Math.max(0, end - meta.startedAt), config.intent));
    }
  }
  if (t.tokens && meta.tokens !== undefined) parts.push(tokenText(meta.tokens, t));
  return { facts: parts, time };
}

/** The subtle line of facts beside a role's name; nothing for a message whose time is unknown. */
export function TurnHeader({
  metas,
  id,
  role,
  live,
  waiting = false,
  lead = true,
  hideTime = false,
  collapse = false,
  nameless = false,
  timeAfterSeparator = false,
}: {
  readonly metas: Store<TurnMetas>;
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly live: boolean;
  /** The turn waits on the user (an approval or a question): its clock steps at the slow waiting tick. */
  readonly waiting?: boolean;
  /** Beside a name: a separator leads. Alone, as a footnote under a bubble: it does not. */
  readonly lead?: boolean;
  /** The time is left out (`chat.timestampWhen` hover, pointer away). */
  readonly hideTime?: boolean;
  /** Runs of spaces in the separators draw as one (the full interface sets text in proportional type). */
  readonly collapse?: boolean;
  /** A user's own name is left out: it is drawn elsewhere. */
  readonly nameless?: boolean;
  /** The time follows the facts after the separator, not the time gap (the minimal header). */
  readonly timeAfterSeparator?: boolean;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const narrow = useNarrow();
  const meta = useStore(metas, (all) => all[id]);
  const ticking = live && meta?.endedAt === undefined && !config.progress.reduceMotion;
  useTicker(
    ticking && config.turns.duration,
    waiting ? config.progress.waitingTickMs : config.progress.tickMs,
  );
  if (meta === undefined) return null;
  const { facts, time } = headerParts(meta, role, config, Date.now(), ticking, narrow, hideTime);
  // Beside a role name (`lead`) the user's own name is already drawn.
  const squash = (text: string): string => (collapse ? text.replace(/\s+/gu, " ") : text);
  const separator = squash(config.turns.separator);
  const line = [(lead || nameless) && role === "user" ? "" : facts.join(separator), time]
    .filter((part) => part !== undefined && part !== "")
    .join(timeAfterSeparator || !collapse ? separator : squash(config.turns.timeGap));
  if (line === "") return null;
  return (
    <span className={lead ? `${theme.typography.chrome} text-subtle` : theme.typography.footnote}>
      {lead ? separator.replace(/^\s+/u, "") : ""}
      {line}
    </span>
  );
}
