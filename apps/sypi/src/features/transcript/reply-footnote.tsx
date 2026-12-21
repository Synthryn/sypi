import type { ReactElement } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { formatElapsed } from "../intent/model.ts";
import { tokenText } from "./turn-header.tsx";
import type { TurnMeta, TurnMetas } from "./turn-meta.ts";

/** The seconds a speed or delay is written in, `0.4s`. */
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/**
 * What the footnote says of a finished reply: that it was stopped, then (with
 * `transcript.replyFootnote` on) the items `transcript.replyFootnoteItems` names, in that order,
 * each left out when its facts are unknown. A stopped reply always says so, whatever the setting.
 */
export function footnoteParts(meta: TurnMeta, config: SypiConfig): string[] {
  const parts: string[] = meta.stopped === true ? [config.runControl.stopped] : [];
  if (!config.turns.replyFootnote) return parts;
  if (meta.startedAt === undefined || meta.endedAt === undefined) return parts;
  for (const item of config.turns.replyFootnoteItems.split(",").map((name) => name.trim())) {
    if (item === "time")
      parts.push(formatElapsed(Math.max(0, meta.endedAt - meta.startedAt), config.intent));
    else if (item === "tokens" && meta.tokens !== undefined)
      parts.push(tokenText(meta.tokens, config.turns));
    else if (item === "cost" && meta.cost !== undefined) parts.push(`$${meta.cost.toFixed(4)}`);
    else if (item === "ttft" && meta.ttftMs !== undefined)
      parts.push(`first word ${seconds(meta.ttftMs)}`);
    else if (item === "tps" && meta.tokensPerSecond !== undefined)
      parts.push(`${meta.tokensPerSecond.toFixed(meta.tokensPerSecond >= 100 ? 0 : 1)} tok/s`);
    else if (item === "cacheMiss" && meta.cacheRead === 0 && (meta.input ?? 0) > 0)
      parts.push(config.turns.cacheMissLabel);
  }
  return parts;
}

function Line({
  metas,
  id,
}: {
  readonly metas: Store<TurnMetas>;
  readonly id: string;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const meta = useStore(metas, (all) => all[id]);
  const parts = meta === undefined ? [] : footnoteParts(meta, config);
  return parts.length === 0 ? null : (
    <span className={theme.typography.footnote}>{parts.join(config.turns.separator)}</span>
  );
}

/** The line under a reply; nothing while the reply streams. */
export function ReplyFootnote({
  turn,
  role,
  continued,
}: {
  readonly turn: { readonly metas: Store<TurnMetas>; readonly id: string } | undefined;
  readonly role: string;
  readonly continued: boolean | undefined;
}): ReactElement | null {
  return role === "assistant" && continued !== true && turn ? (
    <Line metas={turn.metas} id={turn.id} />
  ) : null;
}
