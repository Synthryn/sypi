import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Scrollback, useApp } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import type { ImagesConfig } from "../../config/domains/images.ts";
import { hasPicture } from "../images/results.tsx";
import { WrittenRows } from "../images/view.tsx";
import { cardKind, filePathOf, parseCall } from "../tool-cards/model.ts";
import { EmptyState } from "./empty.tsx";
import { createGrouper, type Group } from "./groups.ts";
import { MessageItem } from "./message.tsx";

const NO_MESSAGES: readonly string[] = [];

/** A run of messages written into the scrollback in one go, and where its group stands. */
interface Piece {
  readonly group: Group;
  readonly at: number;
}

/** What one list has written into the scrollback: each message once, in the order it was written. */
interface Written {
  readonly epoch: string;
  readonly ids: Set<string>;
  readonly pieces: Piece[];
}

/**
 * The clients whose transcript has been on screen. A page or sheet that takes the transcript's
 * place grows the footer over the rows written above it; coming back, the viewport is left with
 * blank rows where they were. So a returning transcript clears the screen and writes its turns
 * again, which leaves the conversation from the top, as it was before the page opened.
 */
const shown = new WeakSet<ClientStore>();

/**
 * Adds the finished messages not written yet. Written rows cannot move, so a tool call that
 * arrives ahead of a message already written (a refused call's row read back after the reply) is
 * written as a further piece of its turn instead of being lost inside a group the terminal already
 * holds. Late text needs no piece: a round's saved text takes over what already streamed.
 */
function record(
  written: Written,
  state: ClientState,
  groups: readonly Group[],
  finished: number,
): void {
  for (let at = 0; at < finished; at++) {
    const group = groups[at] ?? [];
    const fresh = group.filter((id) => !written.ids.has(id));
    if (fresh.length === 0) continue;
    for (const id of fresh) written.ids.add(id);
    const late = fresh.filter((id) => (state.entities.messages[id]?.toolCallIds.length ?? 0) > 0);
    if (fresh.length === group.length) written.pieces.push({ group, at });
    else if (late.length > 0)
      written.pieces.push({ group: Object.assign(late, { continued: true }), at });
  }
}

/** A live group without the messages the scrollback already holds. */
function unwritten(group: Group, ids: ReadonlySet<string>): Group {
  return group.some((id) => ids.has(id)) ? group.filter((id) => !ids.has(id)) : group;
}

/** A piece of the turn that can no longer change: none of its tool calls is still running. */
function settled(state: ClientState, group: Group): boolean {
  return group.every((id) =>
    (state.entities.messages[id]?.toolCallIds ?? []).every(
      (call) => state.entities.toolCalls[call]?.status !== "running",
    ),
  );
}

/** Whether a message made a call that shows a picture. */
function pictured(state: ClientState, images: ImagesConfig, group: Group): boolean {
  return group.some((id) =>
    (state.entities.messages[id]?.toolCallIds ?? []).some((callId) => {
      const call = state.entities.toolCalls[callId];
      if (call === undefined) return false;
      const kind = cardKind(call);
      const file = filePathOf(kind, parseCall(call.name, call.input));
      return hasPicture(images, kind === "read", file, call.output);
    }),
  );
}

/**
 * How many groups are final: everything before the running turn, then the turn's pieces up to the
 * first one still in motion. The newest piece stays live until the run ends.
 */
function finishedCount(
  state: ClientState,
  sessionId: string,
  groups: readonly Group[],
  images: ImagesConfig,
): number {
  const session = state.entities.sessions[sessionId];
  const request = groups.findLastIndex((g) => state.entities.messages[g[0] ?? ""]?.role === "user");
  // Scrollback rows are text, so a picture cannot be written: the turn that shows one, and what
  // follows it (the reply), stays live until the next request writes it with a placeholder card.
  const picture = images.startOpen
    ? groups.findLastIndex((g, at) => at > request && pictured(state, images, g))
    : -1;
  const cap = picture < 0 ? groups.length : picture;
  if (state.entities.runs[session?.runIds.at(-1) ?? ""]?.status !== "running")
    return Math.min(groups.length, cap);
  let done = request + 1;
  while (done < groups.length - 1 && settled(state, groups[done] ?? [])) done += 1;
  return Math.min(done, cap);
}

/**
 * The Zen `transcript` slot: finished messages are written once into the terminal's own
 * scrollback; only the turn still in motion stays in the footer, its newest rows in view.
 */
export function InlineTranscript({
  client,
  app,
  actions,
  wide = false,
}: {
  client: ClientStore;
  app: AppStore;
  actions: ActionRegistry;
  /** The minimal interface: the whole width, not Zen's centred column. */
  wide?: boolean;
}): ReactElement {
  const terminal = useApp();
  const sessionId = useStore(client, (s) => s.activeSessionId);
  const { config } = useEnvironment();
  const { groupReplies: merge, groupChunk } = config.transcript;
  const { columnWidth } = useTranscriptLayout();
  const images = config.images;
  const [grouper] = useState(createGrouper);
  const groups = useStore(client, (s) =>
    grouper(
      s,
      sessionId,
      sessionId === undefined ? NO_MESSAGES : selectMessageIds(s, sessionId),
      merge,
      groupChunk,
    ),
  );
  const finished = useStore(client, (s) =>
    sessionId === undefined ? 0 : finishedCount(s, sessionId, groups, images),
  );
  // Written scrollback cannot change: another session, a cleared one or older history loaded in
  // front starts over on a cleared screen, before anything of the new list is written.
  const epoch = `${sessionId ?? ""}\n${groups[0]?.[0] ?? ""}`;
  // The first mount keeps the terminal's earlier scrollback; a return clears it and writes anew.
  const [written, setWritten] = useState(() => (shown.has(client) ? "" : epoch));
  const [log, setLog] = useState((): Written => ({ epoch, ids: new Set(), pieces: [] }));
  // The screen is cleared for a new list: nothing of it is written yet.
  if (log.epoch !== epoch) setLog({ epoch, ids: new Set(), pieces: [] });
  const pieces = useMemo(() => {
    if (log.epoch !== epoch) return [];
    record(log, client.get(), groups, finished);
    return [...log.pieces];
  }, [client, log, epoch, groups, finished]);
  useEffect(() => {
    shown.add(client);
  }, [client]);
  useEffect(() => {
    if (written === epoch) return undefined;
    let live = true;
    void terminal
      .clearScrollback()
      .catch(() => undefined) // a plain screen has no scrollback to clear
      .finally(() => {
        if (live) setWritten(epoch);
      });
    return () => {
      live = false;
    };
  }, [terminal, epoch, written]);
  if (sessionId === undefined || groups.length === 0) {
    return <EmptyState client={client} app={app} actions={actions} />;
  }
  const width = wide ? {} : { maxWidth: `${columnWidth}ch` };
  const item = (group: Group, at: number): ReactElement => (
    <MessageItem client={client} messageId={group[0] ?? ""} group={group} position={at} />
  );
  return (
    <div className="flex flex-col min-h-0 w-full">
      {written === epoch && (
        <Scrollback key={epoch} items={pieces}>
          {({ group, at }) => (
            // Full width on the theme's background: the rows above the footer read as one surface.
            <WrittenRows>
              <div className="flex flex-col w-full bg-background">
                <div className="flex flex-col w-full self-center" style={width}>
                  {item(group, at)}
                </div>
              </div>
            </WrittenRows>
          )}
        </Scrollback>
      )}
      <div
        className="flex flex-col justify-end min-h-0 overflow-hidden w-full self-center"
        style={width}
      >
        {groups.slice(finished).map((whole, at) => {
          const group = unwritten(whole, log.ids);
          return (
            group.length > 0 && (
              <div key={group[0] ?? at} className="flex flex-col shrink-0">
                {item(group, finished + at)}
              </div>
            )
          );
        })}
      </div>
    </div>
  );
}
