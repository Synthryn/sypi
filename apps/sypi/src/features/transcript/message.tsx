import { memo, type ReactElement, type ReactNode } from "react";
import { Markdown } from "sytui";
import { Slot } from "../../slots/slot.tsx";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import {
  selectBlock,
  selectMessage,
  selectSessionUi,
  selectToolCall,
} from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { CopyCodeBlocks } from "./code-copy.tsx";
import { buttonClass } from "../ui.tsx";
import { PackageRequestLine, isPackageReply, packageRequest } from "./package-request.tsx";
import { failureText, ranTools } from "./failure.ts";

/** What the message slots receive: the entity to draw. */
export interface MessageProps {
  readonly messageId: string;
}
export interface ThinkingProps {
  readonly blockId: string;
}

const BUBBLE_WIDTH = {
  "1/2": "max-w-1/2",
  "2/3": "max-w-2/3",
  "3/4": "max-w-3/4",
  "4/5": "max-w-4/5",
  full: "max-w-full",
} as const;

/** One row is 1 rem, which is spacing step 4. */
const PADDING_Y = ["py-0", "py-4", "py-8", "py-12"] as const;

/** Side margin in columns (a `ch` is one column; a `rem` is one row, nearly two columns wide). */
const GUTTER_CLASS = ["px-0", "px-[1ch]", "px-[2ch]", "px-[3ch]"] as const;

/** Rows of padding under a message, by the `spacing` setting. */
export const SPACING_CLASS = ["pb-0", "pb-4", "pb-8", "pb-12"] as const;

interface MessageItemProps {
  readonly client: ClientStore;
  readonly messageId: string;
}

/** The text of every block of a message, one per line. */
const joinBlocks = (state: ClientState, messageId: string): string =>
  (selectMessage(state, messageId)?.blockIds ?? [])
    .map((id) => selectBlock(state, id)?.text ?? "")
    .join("\n");

/** True while this message is the newest of its session and a run of that session is still going. */
function isStreaming(state: ClientState, messageId: string): boolean {
  const message = selectMessage(state, messageId);
  const session = message === undefined ? undefined : state.entities.sessions[message.sessionId];
  if (session === undefined || session.messageIds.at(-1) !== messageId) return false;
  const run = state.entities.runs[session.runIds.at(-1) ?? ""];
  return run?.status === "running";
}

/** The role marker and name; the bubble, flat block or compact line around the content is the style. */
function Frame({
  role,
  wide = false,
  failed = false,
  children,
}: {
  role: "user" | "assistant";
  /** A failed turn: the bubble takes the danger tint. */
  failed?: boolean;
  /** Fills the bubble's maximum width: tool cards need the room a text reply does not. */
  wide?: boolean;
  children: ReactNode;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const t = config.transcript;
  const { padCard, gap } = theme.spacing[config.density];
  const marker = (
    <span className={role === "user" ? "text-ink" : "text-accent"}>{theme.icons[role]}</span>
  );
  const name = role === "user" ? t.userLabel : t.assistantLabel;
  const heading = t.roleLabels && (
    <div className={`flex flex-row ${gap}`}>
      {marker}
      <span className={`${theme.typography.chrome} ${theme.typography.strong} text-subtle`}>
        {name}
      </span>
    </div>
  );
  if (t.style === "compact") {
    return (
      <div className={`flex flex-row ${gap}`}>
        {t.roleLabels && marker}
        <div className="flex flex-1 flex-col min-w-0">{children}</div>
      </div>
    );
  }
  if (t.style === "flat") {
    return (
      <div className="flex flex-col w-full">
        {heading}
        {children}
      </div>
    );
  }
  const bubble = `flex flex-col ${wide ? "w-full " : ""}${BUBBLE_WIDTH[t.bubbleWidth]} ${theme.radius.card} ${padCard.replace(/^p-/u, "px-")} ${PADDING_Y[t.bubblePaddingY] ?? ""} ${
    failed ? "bg-danger-soft" : role === "user" ? "bg-raised" : "bg-surface"
  }`;
  return (
    <div className={`flex flex-row ${role === "user" ? "justify-end" : "justify-start"}`}>
      <div className={bubble}>
        {heading}
        {children}
      </div>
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
  const { config } = useEnvironment();
  const block = useStore(client, (s) => selectBlock(s, blockId));
  if (block === undefined) return null;
  return (
    <div className="flex flex-col">
      <Markdown
        source={block.text}
        streaming={streaming}
        codeBlock={{ lineNumbers: config.transcript.codeLineNumbers }}
      />
      <CopyCodeBlocks text={block.text} />
    </div>
  );
}

/** `tool.card.<kind>`: the kind is the tool name restricted to what a slot id allows. */
function toolSlot(name: string): string {
  const kind = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^[^a-z]+/u, "");
  return `tool.card.${kind === "" ? "tool" : kind}`;
}

function ToolCall({ client, id }: { client: ClientStore; id: string }): ReactElement | null {
  const call = useStore(client, (s) => selectToolCall(s, id));
  return call === undefined ? null : <Slot id={toolSlot(call.name)} props={{ toolCallId: id }} />;
}

function ToolCalls({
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

function Block({
  client,
  blockId,
  streaming,
}: {
  client: ClientStore;
  blockId: string;
  streaming: boolean;
}): ReactElement | null {
  const kind = useStore(client, (s) => selectBlock(s, blockId)?.kind);
  if (kind === "thinking") return <Slot id="message.thinking" props={{ blockId }} />;
  return kind === undefined ? null : (
    <TextBlock client={client} blockId={blockId} streaming={streaming} />
  );
}

export function userMessage(client: ClientStore): (props: MessageProps) => ReactElement {
  return function UserMessage({ messageId }) {
    const message = useStore(client, (s) => selectMessage(s, messageId));
    const text = useStore(client, (s) => joinBlocks(s, messageId));
    const request = packageRequest(text);
    if (message === undefined) return <></>;
    if (request !== undefined)
      return <PackageRequestLine client={client} messageId={messageId} request={request} />;
    return (
      <Frame role="user">
        <p className="break-words text-ink">{text}</p>
      </Frame>
    );
  };
}

/** The words of the user message this turn answers: what Retry sends again. */
function requestBefore(state: ClientState, messageId: string): string | undefined {
  const ids = state.entities.sessions[selectMessage(state, messageId)?.sessionId ?? ""]?.messageIds;
  const at = ids?.indexOf(messageId) ?? -1;
  const asked = ids
    ?.slice(0, Math.max(at, 0))
    .findLast((id) => selectMessage(state, id)?.role === "user");
  return asked === undefined ? undefined : joinBlocks(state, asked);
}

/** The error card of a failed turn: what happened, in the provider's words when it gave them. */
function FailedCard({
  client,
  messageId,
}: {
  client: ClientStore;
  messageId: string;
}): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const t = config.transcript;
  const { gap } = theme.spacing[config.density];
  const copy = useCopy();
  const reason = useStore(client, (s) => selectMessage(s, messageId)?.failure?.reason);
  const blocked = useStore(client, (s) => selectMessage(s, messageId)?.failure?.blocked === true);
  const limit = useStore(client, (s) => selectMessage(s, messageId)?.failure?.limit === true);
  const text = useStore(client, (s) => joinBlocks(s, messageId));
  const request = useStore(client, (s) => requestBefore(s, messageId));
  const tools = useStore(client, (s) => ranTools(s, messageId));
  const details = failureText(config.failures, { reason, text, ranTools: tools });
  const raw = reason ?? text;
  return (
    <div className={`flex flex-col ${gap}`}>
      <div className={`flex flex-row ${gap}`}>
        <span className="text-danger">{theme.icons.danger}</span>
        <span className={`${theme.typography.strong} text-danger`}>
          {blocked ? t.blockedTitle : limit ? t.limitTitle : t.failedTitle}
        </span>
      </div>
      {details !== "" && <p className="break-words text-ink">{details}</p>}
      <div className={`flex flex-row flex-wrap ${gap}`}>
        {blocked && t.newSessionLabel !== "" && (
          <button
            className={buttonClass("primary", theme.radius.control)}
            onClick={() => void actions.run("session.new")}
          >
            {t.newSessionLabel}
          </button>
        )}
        {blocked && config.fork.blockedLabel !== "" && (
          <button
            className={buttonClass("secondary", theme.radius.control)}
            onClick={() => void actions.run("session.fork")}
          >
            {config.fork.blockedLabel}
          </button>
        )}
        {limit && t.continueLabel !== "" && (
          <button
            className={buttonClass("primary", theme.radius.control)}
            onClick={() => void actions.run("session.send", config.runtime.continueText)}
          >
            {t.continueLabel}
          </button>
        )}
        {!blocked && !limit && request !== undefined && request !== "" && t.retryLabel !== "" && (
          <button
            className={buttonClass("primary", theme.radius.control)}
            onClick={() => void actions.run("session.send", request)}
          >
            {t.retryLabel}
          </button>
        )}
        {details !== "" && t.copyDetailsLabel !== "" && (
          <button
            className={buttonClass("secondary", theme.radius.control)}
            onClick={() => copy(raw)}
          >
            {t.copyDetailsLabel}
          </button>
        )}
      </div>
    </div>
  );
}

export function assistantMessage(client: ClientStore): (props: MessageProps) => ReactElement {
  return function AssistantMessage({ messageId }) {
    const hasTools = useStore(
      client,
      (s) => (selectMessage(s, messageId)?.toolCallIds.length ?? 0) > 0,
    );
    const failed = useStore(client, (s) => selectMessage(s, messageId)?.failure !== undefined);
    return (
      <Frame role="assistant" wide={hasTools} failed={failed}>
        {failed ? (
          <>
            <FailedCard client={client} messageId={messageId} />
            <ToolCalls client={client} messageId={messageId} />
          </>
        ) : (
          <Body client={client} messageId={messageId} />
        )}
      </Frame>
    );
  };
}

/** First non-empty line of a thinking block: the collapsed summary. */
const summaryOf = (text: string): string =>
  text
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

export function thinkingBlock(client: ClientStore): (props: ThinkingProps) => ReactElement {
  return function ThinkingBlock({ blockId }) {
    const { theme, config } = useEnvironment();
    const t = config.transcript;
    const block = useStore(client, (s) => selectBlock(s, blockId));
    const sessionId = useStore(client, (s) => selectMessage(s, block?.messageId ?? "")?.sessionId);
    const toggled = useStore(
      client,
      (s) => sessionId !== undefined && blockId in selectSessionUi(s, sessionId).expanded,
    );
    if (block === undefined || sessionId === undefined) return <></>;
    const open = t.thinkingCollapsed === toggled;
    return (
      <div className="flex flex-col">
        <button
          className={`flex flex-row gap-1 ${theme.typography.chrome} text-subtle`}
          onClick={() => client.toggleExpanded(sessionId, blockId)}
        >
          <span>{open ? t.thinkingOpenGlyph : t.thinkingClosedGlyph}</span>
          <span className="italic">{t.thinkingLabel}</span>
          {!open && <span className="truncate">{summaryOf(block.text)}</span>}
        </button>
        {open && (
          <div className="text-subtle">
            <Markdown source={block.text} streaming={false} />
          </div>
        )}
      </div>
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
}: MessageItemProps): ReactElement {
  const { config } = useEnvironment();
  const role = useStore(client, (s) => selectMessage(s, messageId)?.role);
  const hidden = useStore(client, (s) => isPackageReply(s, messageId));
  if (hidden) return <></>;
  const slot =
    role === "user" ? "message.user" : role === "assistant" ? "message.assistant" : undefined;
  return (
    <div
      className={`${SPACING_CLASS[config.transcript.spacing] ?? ""} ${GUTTER_CLASS[config.transcript.gutter] ?? ""}`}
    >
      {slot === undefined ? (
        <SystemText client={client} messageId={messageId} />
      ) : (
        <Slot id={slot} props={{ messageId }} />
      )}
    </div>
  );
});
