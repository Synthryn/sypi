import { memo, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { isStreaming } from "./streaming.ts";
import { Slot, useUiMode } from "../../slots/slot.tsx";
import type { ClientStore } from "../../state/client-store.ts";
import { selectBlock, selectMessage, selectMessageWaiting } from "../../state/selectors.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useTicker } from "../ticker.ts";
import { MessageMarkdown } from "./code-toolbar.tsx";
import { useRevealedText } from "./reveal.ts";
import { PackageRequestLine, isPackageReply, packageRequest } from "./package-request.tsx";
import { joinBlocks } from "./failure.ts";
import { FailedCard } from "./failed-card.tsx";
import { Shimmer } from "./shimmer.tsx";
import type { Group } from "./groups.ts";
import { TurnHeader } from "./turn-header.tsx";
import { ReplyFootnote } from "./reply-footnote.tsx";
import { avatarGlyph } from "./chat-look.ts";
import type { TurnMetas } from "./turn-meta.ts";
import { useStore } from "../../state/store.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useBarState } from "./bar-state.ts";
import { MarkedText } from "../find-bar/marked.tsx";
import { useFound } from "../find-bar/marks.ts";
import { BUBBLE_WIDTH, PADDING_Y } from "./bubble-style.ts";
import { useFadeIn } from "./fade.ts";
import { ToolCall } from "./tool-call.tsx";
import { useContextTarget } from "../context-menu/target.ts";

/** What the message slots receive: the entity to draw. */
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
const GUTTER_CLASS = ["px-0", "px-col-1", "px-col-2", "px-col-3"] as const;
/** Rows of padding under a message, by the `spacing` setting. */
export const SPACING_CLASS = ["pb-0", "pb-4", "pb-8", "pb-12"] as const;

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

/** The role marker and name; the bubble, flat block or compact line around the content is the style. */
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
  const { padCard, gap } = theme.spacing[config.density];
  const { reduceMotion, livePulse, pulseMs } = config.progress;
  const live = turn?.live === true && turn.waiting !== true && livePulse !== "off" && !reduceMotion;
  const beat = useTicker(live, pulseMs);
  const [over, setOver] = useState(false);
  const [tapped, setTapped] = useState(false);
  const hoverTime = config.chat.timestampWhen === "hover";
  // The time is drawn while the pointer is over the message (a tap on a touch screen).
  const hideTime = hoverTime && !over && !tapped;
  const hover = hoverTime
    ? {
        onHoverStart: () => setOver(true),
        onHoverEnd: () => setOver(false),
        onClick: () => setTapped((was) => !was),
      }
    : {};
  const label = `${theme.typography.chrome} ${theme.typography.strong} text-subtle`;
  // The reply's mark breathes while it streams, on the beat the live pulse already keeps.
  const dim = live && config.progress.typingMark && beat % 2 === 1;
  const tone = role === "user" ? "text-ink" : dim ? "text-subtle" : "text-accent";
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
        live={turn.live}
        waiting={turn.waiting === true}
        lead={lead}
        hideTime={hideTime}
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
          {footer}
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
        {footer}
        <ReplyFootnote turn={turn} role={role} continued={continued} />
      </div>
    );
  }
  // The bubble holds the words alone. Who and when are footnotes under it; the author's small
  // mark stands in the margin at the bubble's side, so both sides keep the same margin to the
  // content column.
  const user = role === "user";
  // Yours is the raised bubble, the reply a calmer surface of its own, the page showing between
  // them; code sits darker inside it. A failed reply takes the danger tint.
  const flat = !user && !failed;
  const tint = failed ? "bg-danger-soft" : user ? "bg-raised" : "bg-surface";
  const shape = flat
    ? `max-w-full rounded-bubble ${padCard.replace(/^p-/u, "px-")} ${PADDING_Y[t.bubblePaddingY] ?? ""}`
    : `${BUBBLE_WIDTH[t.bubbleWidth]} rounded-bubble ${padCard.replace(/^p-/u, "px-")} ${PADDING_Y[t.bubblePaddingY] ?? ""}`;
  const bubble = `flex flex-col ${wide || flat ? "flex-1 min-w-0 " : ""}${shape} ${tint}`;
  const note = !continued && header(false);
  const right = user && config.chat.userAlign === "right";
  const side = right ? "justify-end" : "justify-start";
  // Beside a left-hand bubble the mark's column is kept (empty for yours) so the two sides line up.
  const mark = !right && glyph !== "" && (
    <span
      className={`${theme.typography.chrome} ${dim ? "text-subtle" : "text-accent"}${continued || user ? " invisible" : ""}`}
    >
      {glyph}
    </span>
  );
  return (
    <div className="flex flex-col" {...hover}>
      <div className={`flex flex-row ${gap} ${side}`}>
        {mark}
        <div className={bubble}>{children}</div>
      </div>
      {(note !== false || footer !== undefined) && (
        // Under the bubble, on its own side; a left-hand note clears the mark's column.
        <div className={`flex flex-row items-center pt-col-1 ${gap} ${side}`}>
          {!right && glyph !== "" && (
            <span className={`${theme.typography.chrome} invisible`}>{glyph}</span>
          )}
          {note}
          {footer}
          <ReplyFootnote turn={turn} role={role} continued={continued} />
        </div>
      )}
    </div>
  );
}

function TextBlock({
  client,
  blockId,
  streaming,
}: {
  client: ClientStore;
  blockId: string;
  streaming: boolean;
}): ReactElement | null {
  const block = useStore(client, (s) => selectBlock(s, blockId));
  const found = useFound(blockId, block?.text);
  const shown = useRevealedText(block?.text ?? "", streaming);
  if (block === undefined) return null;
  if (found !== undefined) return <MarkedText text={block.text} found={found} />;
  return <MessageMarkdown client={client} text={shown} streaming={streaming} />;
}

export function ToolCalls({
  client,
  messageId,
}: {
  client: ClientStore;
  messageId: string;
}): ReactElement {
  const message = useStore(client, (s) => selectMessage(s, messageId));
  return (
    <>
      {message?.toolCallIds.map((id) => (
        <ToolCall key={id} client={client} id={id} />
      ))}
    </>
  );
}

/** The blocks of a message in order, then its tool calls. Thinking blocks go through their own slot. */
function Body({ client, messageId }: { client: ClientStore; messageId: string }): ReactElement {
  const message = useStore(client, (s) => selectMessage(s, messageId));
  const streaming = useStore(client, (s) => isStreaming(s, messageId));
  return (
    <>
      {message?.blockIds.map((blockId) => (
        <Block key={blockId} client={client} blockId={blockId} streaming={streaming} />
      ))}
      <ToolCalls client={client} messageId={messageId} />
    </>
  );
}

export function Block({
  client,
  blockId,
  streaming,
}: {
  client: ClientStore;
  blockId: string;
  streaming: boolean;
}): ReactElement | null {
  const kind = useStore(client, (s) => selectBlock(s, blockId)?.kind);
  const { config } = useEnvironment();
  if (kind === "thinking" && config.transcript.thinkingHidden) return null;
  if (kind === "thinking") return <Slot id="message.thinking" props={{ blockId }} />;
  return kind === undefined ? null : (
    <TextBlock client={client} blockId={blockId} streaming={streaming} />
  );
}

const NO_METAS: Store<TurnMetas> = createStore<TurnMetas>({});

export function userMessage(
  client: ClientStore,
  metas: Store<TurnMetas> = NO_METAS,
): (props: MessageProps) => ReactElement {
  return function UserMessage({ messageId }) {
    const message = useStore(client, (s) => selectMessage(s, messageId));
    const text = useStore(client, (s) => joinBlocks(s, messageId));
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
          <p className="break-words text-ink">{text}</p>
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
    const { theme, config } = useEnvironment();
    const ids = [messageId, ...followers];
    const hasTools = useStore(client, (s) =>
      ids.some((id) => (selectMessage(s, id)?.toolCallIds.length ?? 0) > 0),
    );
    const failed = useStore(client, (s) => selectMessage(s, messageId)?.failure !== undefined);
    const live = useStore(client, (state) => isStreaming(state, ids.at(-1) ?? messageId));
    const waiting = useStore(client, (s) => selectMessageWaiting(s, messageId));
    return (
      <Frame
        role="assistant"
        wide={hasTools}
        failed={failed}
        continued={continued}
        turn={{ metas, id: messageId, live, waiting }}
      >
        {failed ? (
          <>
            <FailedCard client={client} messageId={messageId} />
            <ToolCalls client={client} messageId={messageId} />
          </>
        ) : (
          <div className={`flex flex-col ${theme.spacing[config.density].gap}`}>
            {ids.map((id) => (
              <Body key={id} client={client} messageId={id} />
            ))}
          </div>
        )}
      </Frame>
    );
  };
}

function SystemText({ client, messageId }: MessageItemProps): ReactElement {
  const text = useStore(client, (s) => joinBlocks(s, messageId));
  return <span className="text-subtle">{text}</span>;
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
  const minimal = useUiMode() === "minimal";
  const gap = group?.continues === true ? "" : (SPACING_CLASS[config.transcript.spacing] ?? "");
  const margin = minimal && config.minimalMessages.gutter === "none" ? 0 : config.transcript.gutter;
  const fade = useFadeIn(fresh);
  useEffect(() => onShown?.(messageId), [onShown, messageId]);
  const role = useStore(client, (s) => selectMessage(s, messageId)?.role);
  const hidden = useStore(client, (s) => isPackageReply(s, messageId));
  const live = useStore(client, (s) => isStreaming(s, group?.at(-1) ?? messageId));
  const target = useContextTarget("message", { ids: group ?? [messageId] });
  const slot = role === "user" || role === "assistant" ? `message.${role}` : undefined;
  const { barShown, visible, props } = useBarState(
    config.messageActions,
    slot !== undefined && group?.continues !== true && !live && !minimal,
    target,
    client,
    group?.at(-1) ?? messageId,
  );
  if (hidden) return <></>;
  return (
    <div
      {...(slot === undefined ? {} : props)}
      {...(position === undefined || role === undefined
        ? {}
        : { "data-testid": `transcript-message-${role}-${position}` })}
      style={fade}
      className={`${gap} ${GUTTER_CLASS[margin] ?? ""}`}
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
            <Slot id="message.actions" props={{ ids: group ?? [messageId], visible, role }} />
          )}
        </>
      )}
    </div>
  );
});
