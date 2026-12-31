import { memo, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { isStreaming } from "./streaming.ts";
import { Slot, useUiMode } from "../../slots/slot.tsx";
import type { ClientStore } from "../../state/client-store.ts";
import { gapY } from "../../ui/space.ts";
import { selectMessage, selectMessageWaiting } from "../../state/selectors.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { useTicker } from "../ticker.ts";
import { ControlHeight } from "../../ui/control-size.ts";
import { useMetrics } from "../../ui/metrics.ts";
import { PackageRequestLine, isPackageReply, packageRequest } from "./package-request.tsx";
import { joinBlocks } from "./failure.ts";
import { FailedCard } from "./failed-card.tsx";
import { ReplyAvatar } from "./reply-avatar.tsx";
import { Shimmer } from "./shimmer.tsx";
import type { Group } from "./groups.ts";
import { TurnHeader } from "./turn-header.tsx";
import { ReplyFootnote } from "./reply-footnote.tsx";
import { avatarGlyph } from "./chat-look.ts";
import type { TurnMetas } from "./turn-meta.ts";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useBarState } from "./bar-state.ts";
import { BUBBLE_WIDTH, PADDING_Y } from "./bubble-style.ts";
import { useFadeIn } from "./fade.ts";
import { LongText } from "../../ui/long-text-view.tsx";
import { Block, ToolCalls } from "./blocks.tsx";
import { MarkedText } from "../find-bar/marked.tsx";
import { useFound } from "../find-bar/marks.ts";
import { useContextTarget } from "../context-menu/target.ts";
import { showSmuggled } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";

export interface MessageProps {
  readonly messageId: string;
  /** Messages that continue this one in the same bubble. */
  readonly followers?: readonly string[];
  /** A later piece of a long turn: no header, drawn as part of the turn above. */
  readonly continued?: boolean;
}
export interface ThinkingProps {
  readonly blockId: string;
}

/** Side margin in columns (a `ch` is one column; a `rem` is one row, nearly two columns wide). */
const GUTTER_LEFT = ["pl-0", "pl-col-1", "pl-col-2", "pl-col-3"] as const;
export const GUTTER_RIGHT = ["pr-0", "pr-col-1", "pr-col-2", "pr-col-3"] as const;
/** Rows of padding under a message, by the `spacing` setting. */
const SPACING_CLASS = ["pb-0", "pb-4", "pb-8", "pb-12"] as const;

interface MessageItemProps {
  readonly client: ClientStore;
  readonly messageId: string;
  /** The messages drawn in this bubble, leader first; absent or one entry for a message alone. */
  readonly group?: Group | undefined;
  /** Arrived while the feed was open: it fades in where text can be dimmed. */
  readonly fresh?: boolean;
  /** Called once the message is on screen, so a later render of it no longer fades it in. */
  readonly onShown?: (messageId: string) => void;
  /** Where the message sits in the feed: with its role, its stable test id (message ids differ per home). */
  readonly position?: number;
}

function Frame({
  role,
  wide = false,
  failed = false,
  continued = false,
  turn,
  footer,
  children,
}: {
  role: "user" | "assistant";
  /** The message the header speaks for, whether it streams, and whether it waits on the user. */
  turn?: {
    readonly metas: Store<TurnMetas>;
    readonly id: string;
    readonly live: boolean;
    /** Text or a tool call of this reply is on screen. */
    readonly begun?: boolean;
    readonly waiting?: boolean;
  };
  /** A failed turn: the bubble takes the danger tint. */
  failed?: boolean;
  /** A later piece of a long turn: the label row is left out. */
  continued?: boolean;
  /** Fills the bubble's maximum width: tool cards need the room a text reply does not. */
  wide?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const t = config.transcript;
  const layout = useTranscriptLayout();
  const { padCardX, gap } = theme.spacing[config.density];
  const { reduceMotion, livePulse, pulseMs } = config.progress;
  // The mark moves only until the reply has something to read: nothing blinks above changing text.
  const live =
    turn?.live === true &&
    turn.begun !== true &&
    turn.waiting !== true &&
    livePulse !== "off" &&
    !reduceMotion;
  const beat = useTicker(live, pulseMs);
  const [over, setOver] = useState(false);
  const [tapped, setTapped] = useState(false);
  const hoverTime = config.chat.timestampWhen === "hover";
  // The time is drawn while the pointer is over the message (a tap on a touch screen).
  const hideTime = hoverTime && !over && !tapped;
  // The pointer also reveals the actions under your message (Edit): at rest the row is the meta alone.
  const hover = {
    onHoverStart: () => setOver(true),
    onHoverEnd: () => setOver(false),
    ...(hoverTime ? { onClick: () => setTapped((was) => !was) } : {}),
  };
  // Buttons under a message take one height, set here and not by each caller.
  const actions =
    footer !== undefined && (over || tapped) ? (
      <ControlHeight value="compact">{footer}</ControlHeight>
    ) : undefined;
  const label = `${theme.typography.chrome} ${theme.typography.strong} text-subtle`;
  // The reply's mark breathes while it streams, on the beat the live pulse already keeps.
  const dim = live && config.progress.typingMark && beat % 2 === 1;
  const tone = role === "user" ? "text-ink" : dim ? "text-subtle" : "text-primary";
  const name = role === "user" ? t.userLabel : t.assistantLabel;
  const glyph = avatarGlyph(config.chat, theme.icons, role, name === "" ? role : name);
  const marker = glyph !== "" && (
    <span className={`${tone}${continued ? " invisible" : ""}`}>{glyph}</span>
  );
  const header = (lead: boolean) =>
    turn !== undefined && (
      <TurnHeader
        metas={turn.metas}
        id={turn.id}
        role={role}
        lead={lead}
        hideTime={hideTime}
        collapse
      />
    );
  const heading = t.roleLabels && !continued && (
    <div className={`flex flex-row ${gap}`}>
      {marker}
      {live && livePulse === "shimmer" ? (
        <Shimmer text={name} frame={beat} className={label} />
      ) : (
        <span className={label}>{name}</span>
      )}
      {header(true)}
    </div>
  );
  if (t.style === "compact") {
    return (
      <div className={`flex flex-row ${gap}`} {...hover}>
        {t.roleLabels && marker}
        <div className="flex flex-1 flex-col min-w-0">
          {children}
          {actions}
          <ReplyFootnote turn={turn} role={role} continued={continued} />
        </div>
      </div>
    );
  }
  if (t.style === "flat") {
    return (
      <div className="flex flex-col w-full" {...hover}>
        {heading}
        {children}
        {actions}
        <ReplyFootnote turn={turn} role={role} continued={continued} />
      </div>
    );
  }
  const user = role === "user";
  const note = !continued && header(false);
  const unboxed = !user && !failed;
  const replyHead =
    !user && !continued && (glyph !== "" || note !== false) ? (
      <div className={`flex flex-row items-center min-w-0 pixel:pb-[0.5rem] ${gap}`}>
        {glyph !== "" && <ReplyAvatar glyph={glyph} dim={dim} />}
        {note}
      </div>
    ) : null;
  // Assistant prose sits unboxed on canvas; user turns sit in a tinted bubble and failed turns take danger-soft.
  const pad = `${padCardX} ${PADDING_Y[t.bubblePaddingY] ?? ""}`;
  const widthClass = user ? BUBBLE_WIDTH[layout.bubbleWidth] : "flex-1 min-w-0 max-w-full";
  const bubble = unboxed
    ? "flex flex-col flex-1 min-w-0 w-full"
    : `flex flex-col ${wide && user ? "flex-1 min-w-0 " : ""}${widthClass} rounded-card ${pad} ${failed ? "bg-danger-soft" : "bg-surface"}`;
  const side = user && layout.userAlign === "right" ? "justify-end" : "justify-start";
  const hasFooter =
    (user && note !== false) ||
    actions !== undefined ||
    (!user && !continued && turn !== undefined);
  return (
    <div className="flex flex-col w-full" {...hover}>
      {replyHead}
      <div className={`flex flex-row ${gap} ${side}`}>
        <div className={bubble}>{children}</div>
      </div>
      {hasFooter && (
        <div className={`flex flex-row items-center ${gap} ${side}`}>
          {/* Your time keeps the edge it is aligned to; the buttons appear on its inner side. */}
          {user && layout.userAlign !== "right" && note}
          {actions}
          {user && layout.userAlign === "right" && note}
          <ReplyFootnote turn={turn} role={role} continued={continued} />
        </div>
      )}
    </div>
  );
}

function Body({
  client,
  messageId,
  group,
}: {
  client: ClientStore;
  messageId: string;
  group: readonly string[];
}): ReactElement {
  const message = useStore(client, (s) => selectMessage(s, messageId));
  const streaming = useStore(client, (s) => isStreaming(s, messageId));
  return (
    <>
      {message?.blockIds.map((blockId) => (
        <Block key={blockId} client={client} blockId={blockId} streaming={streaming} />
      ))}
      <ToolCalls client={client} messageId={messageId} group={group} />
    </>
  );
}

const NO_METAS: Store<TurnMetas> = createStore<TurnMetas>({});

export function userMessage(
  client: ClientStore,
  metas: Store<TurnMetas> = NO_METAS,
): (props: MessageProps) => ReactElement {
  return function UserMessage({ messageId }) {
    const message = useStore(client, (s) => selectMessage(s, messageId));
    const text = showSmuggled(useStore(client, (s) => joinBlocks(s, messageId)));
    // A request of one block shows its matches where the block was searched.
    const only = message?.blockIds.length === 1 ? message.blockIds[0] : undefined;
    const found = useFound(only ?? "", only === undefined ? undefined : text);
    const request = packageRequest(text);
    if (message === undefined) return <></>;
    if (request !== undefined)
      return <PackageRequestLine client={client} messageId={messageId} request={request} />;
    return (
      <Frame
        role="user"
        turn={{ metas, id: messageId, live: false }}
        footer={<Slot id="message.user.actions" props={{ messageId }} />}
      >
        {found === undefined ? (
          <LongText className="break-words text-ink" text={text} />
        ) : (
          <MarkedText text={text} found={found} />
        )}
      </Frame>
    );
  };
}

export function assistantMessage(
  client: ClientStore,
  metas: Store<TurnMetas> = NO_METAS,
): (props: MessageProps) => ReactElement {
  return function AssistantMessage({ messageId, followers = [], continued = false }) {
    const ids = [messageId, ...followers];
    const hasTools = useStore(client, (s) =>
      ids.some((id) => (selectMessage(s, id)?.toolCallIds.length ?? 0) > 0),
    );
    const failed = useStore(client, (s) => selectMessage(s, messageId)?.failure !== undefined);
    const live = useStore(client, (state) => isStreaming(state, ids.at(-1) ?? messageId));
    const waiting = useStore(client, (s) => selectMessageWaiting(s, messageId));
    const begun = useStore(client, (s) =>
      ids.some((id) => {
        const message = selectMessage(s, id);
        return (message?.blockIds.length ?? 0) > 0 || (message?.toolCallIds.length ?? 0) > 0;
      }),
    );
    return (
      <Frame
        role="assistant"
        wide={hasTools}
        failed={failed}
        continued={continued}
        turn={{ metas, id: messageId, live, waiting, begun }}
      >
        {failed ? (
          <>
            <FailedCard client={client} messageId={messageId} />
            <ToolCalls client={client} messageId={messageId} />
          </>
        ) : (
          <div className={`flex flex-col ${gapY(1)}`}>
            {ids.map((id) => (
              <Body key={id} client={client} messageId={id} group={ids} />
            ))}
          </div>
        )}
      </Frame>
    );
  };
}

function SystemText({ client, messageId }: MessageItemProps): ReactElement {
  const text = useStore(client, (s) => joinBlocks(s, messageId));
  return <LongText className="text-subtle" text={text} />;
}

export const MessageItem = memo(function MessageItem({
  client,
  messageId,
  group,
  fresh = false,
  onShown,
  position,
}: MessageItemProps): ReactElement {
  const { config } = useEnvironment();
  const minimal = useUiMode() !== "full";
  const margin = useTranscriptLayout().gutter;
  // The bar of `useFeedEdge` takes the margin's first column (a hairline as pixels, still a column
  // wide in the layout), so the reply's words start where the composer's box does.
  const left = Math.max(0, margin - 1);
  const { touch } = useMetrics();
  const fade = useFadeIn(fresh);
  useEffect(() => onShown?.(messageId), [onShown, messageId]);
  const role = useStore(client, (s) => selectMessage(s, messageId)?.role);
  const hidden = useStore(client, (s) => isPackageReply(s, messageId));
  const live = useStore(client, (s) => isStreaming(s, group?.at(-1) ?? messageId));
  const target = useContextTarget("message", { ids: group ?? [messageId] });
  const slot = role === "user" || role === "assistant" ? `message.${role}` : undefined;
  const { barShown, visible, props } = useBarState(
    config.messageActions,
    slot !== undefined && group?.continues !== true && !live && (!minimal || config.ui.touch),
    target,
    client,
    group?.at(-1) ?? messageId,
    // Minimal has no bars; the Touch switch brings the newest reply's alone.
    minimal,
  );
  if (hidden) return <></>;
  // The action bar's row is empty room under the message too, so it counts toward the spacing. It
  // is kept here, not by the bar: the bar loads after the first frame and nothing may move then.
  // A touch bar is three rows tall and opens on a tap, so nothing is kept free for it.
  const barRow = barShown && !touch;
  const reserved = barRow && config.messageActions.reserveRow;
  const rows = Math.max(0, config.transcript.spacing - (barRow ? 1 : 0));
  const gap = group?.continues === true ? "" : (SPACING_CLASS[rows] ?? "");
  return (
    <div
      {...(slot === undefined ? {} : props)}
      {...(position === undefined || role === undefined
        ? {}
        : { "data-testid": `transcript-message-${role}-${position}` })}
      style={fade}
      // The first message keeps a row clear of the header, and scrolls away with it.
      className={`${position === 0 ? "pt-1" : ""} ${gap} ${GUTTER_LEFT[left] ?? ""} ${GUTTER_RIGHT[margin] ?? ""}`}
    >
      {slot === undefined ? (
        <SystemText client={client} messageId={messageId} />
      ) : (
        <>
          <Slot
            id={slot}
            props={{
              messageId,
              followers: group?.slice(1) ?? [],
              continued: group?.continued === true,
            }}
          />
          <Slot id="message.branch" props={{ ids: group ?? [messageId] }} />
          {barShown && (
            <div className={`flex flex-col ${reserved ? "min-h-[1rem]" : ""}`}>
              <Slot id="message.actions" props={{ ids: group ?? [messageId], visible, role }} />
            </div>
          )}
        </>
      )}
    </div>
  );
});
