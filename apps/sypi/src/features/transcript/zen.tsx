import type { ReactElement } from "react";
import { Markdown } from "sytui";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import {
  selectBlock,
  selectMessage,
  selectMessageWaiting,
  selectSessionUi,
  selectToolCall,
} from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MarkedText } from "../find-bar/marked.tsx";
import { useFound } from "../find-bar/marks.ts";
import { isNested } from "../tool-cards/nested-model.ts";
import { FailedCard } from "./failed-card.tsx";
import { joinBlocks } from "./failure.ts";
import { ZenCheckpoint } from "./zen-checkpoint.tsx";
import { Block, ToolCalls } from "./blocks.tsx";
import type { MessageProps, ThinkingProps } from "./message.tsx";
import type { Store } from "../../state/create-store.ts";
import { ZenFrame as Frame } from "./zen-frame.tsx";
import { CliCheckpoint } from "./cli-checkpoint.tsx";
import { CliFrame } from "./cli-frame.tsx";
import type { TurnMetas } from "./turn-meta.ts";
import { isStreaming } from "./streaming.ts";
import { PackageRequestLine, packageRequest } from "./package-request.tsx";
import { useOpenCalls } from "../tool-cards/zen.tsx";
import { ToolCall } from "./tool-call.tsx";

/**
 * The reader's own words: a filled bubble, one cell of padding, one blank filled row above and below.
 * No buttons under it: a finished turn is written once into the terminal's scrollback, where nothing
 * can be pressed, so editing goes through its command and keys (the action bar is off too).
 */
export function zenUserMessage(
  client: ClientStore,
  metas: Store<TurnMetas>,
  ZenFrame: typeof Frame = Frame,
): (props: MessageProps) => ReactElement {
  return function ZenUserMessage({ messageId }) {
    const message = useStore(client, (s) => selectMessage(s, messageId));
    const text = useStore(client, (s) => joinBlocks(s, messageId));
    const only = message?.blockIds.length === 1 ? message.blockIds[0] : undefined;
    const found = useFound(only ?? "", only === undefined ? undefined : text);
    const request = packageRequest(text);
    if (message === undefined) return <></>;
    if (request !== undefined)
      return <PackageRequestLine client={client} messageId={messageId} request={request} />;
    return (
      <ZenFrame role="user" turn={{ metas, id: messageId, live: false }}>
        {found === undefined ? (
          <p className="break-words text-ink">{text}</p>
        ) : (
          <MarkedText text={text} found={found} />
        )}
      </ZenFrame>
    );
  };
}

interface Item {
  readonly kind: "block" | "tool";
  readonly id: string;
}

/**
 * The reply's parts in order: each message's blocks, then its tool calls. A call that draws
 * nothing (a nested one, or any while tool activity is hidden) is left out so it leaves no gap.
 */
function useItems(client: ClientStore, ids: readonly string[]): readonly Item[] {
  const { config } = useEnvironment();
  const hideTools = config.chat.toolActivity === "hidden";
  const hideThinking = config.transcript.thinkingHidden;
  const key = useStore(client, (s) =>
    ids
      .flatMap((id) => {
        const message = selectMessage(s, id);
        const blocks = (message?.blockIds ?? []).filter(
          (blockId) => !(hideThinking && selectBlock(s, blockId)?.kind === "thinking"),
        );
        const tools = (message?.toolCallIds ?? []).filter((callId) => {
          const call = selectToolCall(s, callId);
          return (
            call !== undefined && !isNested(s, callId) && !(hideTools && call.status !== "failed")
          );
        });
        return [...blocks.map((b) => `b${b}`), ...tools.map((t) => `t${t}`)];
      })
      .join("\n"),
  );
  return key === ""
    ? []
    : key.split("\n").map((entry) => ({
        kind: entry.startsWith("b") ? "block" : "tool",
        id: entry.slice(1),
      }));
}

/** The reply as plain text with its tool lines; a blank row between parts, none between two tool lines. */
export function zenAssistantMessage(
  client: ClientStore,
  metas: Store<TurnMetas>,
  ZenFrame: typeof Frame = Frame,
  Checkpoint: typeof ZenCheckpoint = ZenCheckpoint,
  /** The minimal interface: prose stands at the text column (marks sit in the gutter) and an open tool line has a blank row on each side. */
  cli = false,
): (props: MessageProps) => ReactElement {
  return function ZenAssistantMessage({ messageId, followers = [], continued = false }) {
    const ids = [messageId, ...followers];
    const failed = useStore(client, (s) => selectMessage(s, messageId)?.failure !== undefined);
    const streaming = useStore(client, (s) => isStreaming(s, ids.at(-1) ?? messageId));
    const items = useItems(client, ids);
    const opened = useOpenCalls(
      client,
      items.map((item) => (item.kind === "tool" ? item.id : "")),
    );
    const waiting = useStore(client, (s) => selectMessageWaiting(s, messageId));
    const turn = { metas, id: messageId, live: streaming, waiting };
    if (failed) {
      return (
        <ZenFrame role="assistant" turn={turn} continued={continued}>
          <FailedCard client={client} messageId={messageId} />
          <ToolCalls client={client} messageId={messageId} />
        </ZenFrame>
      );
    }
    return (
      <ZenFrame role="assistant" turn={turn} continued={continued}>
        {items.map((item, at) => (
          <div
            key={`${item.kind}-${item.id}`}
            className={
              at === 0 ||
              (item.kind === "tool" &&
                items[at - 1]?.kind === "tool" &&
                !(cli && (opened[at] === true || opened[at - 1] === true)))
                ? ""
                : "pt-4"
            }
          >
            {item.kind === "tool" ? (
              <ToolCall client={client} id={item.id} />
            ) : (
              <div className={cli ? "pl-col-2" : ""}>
                <Block client={client} blockId={item.id} streaming={streaming} />
              </div>
            )}
          </div>
        ))}
        <Checkpoint client={client} messageId={messageId} followers={followers} />
      </ZenFrame>
    );
  };
}

/** A dim italic line, opened with the same toggle the full view uses. */
export function zenThinkingBlock(client: ClientStore): (props: ThinkingProps) => ReactElement {
  return function ZenThinking({ blockId }) {
    const { config } = useEnvironment();
    const t = config.transcript;
    const block = useStore(client, (s) => selectBlock(s, blockId));
    const sessionId = useStore(client, (s) => selectMessage(s, block?.messageId ?? "")?.sessionId);
    const toggled = useStore(
      client,
      (s) => sessionId !== undefined && blockId in selectSessionUi(s, sessionId).expanded,
    );
    if (block === undefined || sessionId === undefined) return <></>;
    const open = t.thinkingCollapsed === toggled;
    const first =
      block.text
        .split("\n")
        .find((line) => line.trim() !== "")
        ?.trim() ?? "";
    return (
      <div className="flex flex-col">
        <button
          data-testid={`thinking-${blockId}`}
          className="flex flex-row gap-1 italic text-subtle"
          onClick={() => client.toggleExpanded(sessionId, blockId)}
        >
          <span>{t.thinkingLabel}</span>
          {!open && <span className="truncate">{first}</span>}
        </button>
        {open && (
          <div className="italic text-subtle">
            <Markdown source={block.text} streaming={false} />
          </div>
        )}
      </div>
    );
  };
}

/** `message.*` for the zen interface, drawn from the same stores as the full view. */
export function declareZenMessages(
  slots: SlotRegistry,
  client: ClientStore,
  metas: Store<TurnMetas>,
): void {
  slots.declare("message.user", zenUserMessage(client, metas), "zen");
  slots.declare("message.assistant", zenAssistantMessage(client, metas), "zen");
  slots.declare("message.thinking", zenThinkingBlock(client), ["zen", "minimal"]);
  slots.declare("message.user", zenUserMessage(client, metas, CliFrame), "minimal");
  slots.declare(
    "message.assistant",
    zenAssistantMessage(client, metas, CliFrame, CliCheckpoint, true),
    "minimal",
  );
}
