import type { ReactElement } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { formatElapsed } from "../intent/model.ts";
import { tokenText } from "./turn-header.tsx";
import type { TurnMeta, TurnMetas } from "./turn-meta.ts";

/**
 * What the footnote says of a finished reply: that it was stopped, then (with
 * `transcript.replyFootnote` on) its time, its tokens, and a cache miss when the provider read none
 * of the input from cache. A stopped reply always says so, whatever the setting.
 */
export function footnoteParts(meta: TurnMeta, config: SypiConfig): string[] {
  const parts: string[] = meta.stopped === true ? [config.runControl.stopped] : [];
  if (!config.turns.replyFootnote) return parts;
  if (meta.startedAt === undefined || meta.endedAt === undefined) return parts;
  parts.push(formatElapsed(Math.max(0, meta.endedAt - meta.startedAt), config.intent));
  if (meta.tokens !== undefined) parts.push(tokenText(meta.tokens, config.turns));
  if (meta.cacheRead === 0 && (meta.input ?? 0) > 0) parts.push(config.turns.cacheMissLabel);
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
