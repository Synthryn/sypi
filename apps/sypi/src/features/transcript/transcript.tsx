import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { VirtualFeed, type VirtualFeedHandle } from "@synthryn/sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useFeedEdge, useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { durationMs } from "../../ui/motion.ts";
import { EmptyState } from "./empty.tsx";
import { createGrouper, type Group } from "./groups.ts";
import { Button } from "../../ui/button.tsx";
import { foldedBefore } from "./fold.ts";
import { JumpPill } from "./jump-pill.tsx";
import { glideToTail, unreadSince } from "./jump.ts";
import { MessageItem } from "./message.tsx";
import type { HistoryPaging } from "./paging.ts";

export const JUMP_ACTION = "transcript.jumpTail";

/** Lets the jump action reach the mounted feed; set by the view while it is mounted. */
export interface TailControl {
  jump: () => void;
  /** Scrolls the message `id` to the top of the feed; does nothing while it is not in the list. */
  reveal: (id: string) => void;
  /** Scrolls to the previous (-1) or next (1) turn's request; past the last one it follows the live end. */
  turn: (direction: -1 | 1) => void;
  /** Scrolls by `delta` rows, or by `delta` viewport heights with `"viewport"`; negative is up. */
  scroll: (delta: number, unit?: "row" | "viewport") => void;
  /** Scrolls to the first loaded message. */
  top: () => void;
}

function Feed({
  client,
  sessionId,
  groups,
  control,
  paging,
}: {
  client: ClientStore;
  sessionId: string;
  groups: readonly Group[];
  control: TailControl;
  paging: HistoryPaging | undefined;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const layout = useTranscriptLayout();
  const edge = useFeedEdge();
  const handle = useRef<VirtualFeedHandle>(null);
  const ids = groups.map((group) => group[0] ?? "");
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const first = useRef(0);
  const jumpMsRef = useRef(0);
  const savedAnchor = useRef(client.get().ui[sessionId]?.scrollAnchor);
  const [atTail, setAtTail] = useState(savedAnchor.current === undefined);
  const atTailRef = useRef(atTail);
  // How many messages there were when the live end was last in view: the pill counts past it
  // (messages, not groups: a long turn is one group that keeps growing).
  const total = useStore(client, (s) => selectMessageIds(s, sessionId).length);
  const atLeave = useRef(total);
  const glide = useRef<() => void>(() => undefined);
  const jumpMs = config.progress.smoothJump ? durationMs(theme, config, "standard") : 0;
  useEffect(() => {
    if (atTail) atLeave.current = total;
    jumpMsRef.current = jumpMs;
  });
  // Messages already on screen when the feed opened (or seen once) do not fade in again.
  const [shown] = useState(() => new Set(ids));
  const markShown = useCallback((id: string) => void shown.add(id), [shown]);

  const remember = useCallback(() => {
    const messageId = idsRef.current[first.current];
    client.setScrollAnchor(
      sessionId,
      atTailRef.current || messageId === undefined ? undefined : { messageId, offset: 0 },
    );
  }, [client, sessionId]);

  useEffect(() => {
    control.jump = () => {
      // Asking for the live end: a page of older history still on its way is no longer wanted.
      paging?.cancel();
      glide.current();
      if (handle.current !== null) glide.current = glideToTail(handle.current, jumpMsRef.current);
    };
    control.reveal = (id) => {
      const at = groupsRef.current.findIndex((group) => group.includes(id));
      if (at >= 0) handle.current?.scrollToIndex(at, "start");
    };
    control.turn = (direction) => {
      const current = first.current;
      const starts = groupsRef.current.flatMap((group, at) =>
        client.get().entities.messages[group[0] ?? ""]?.role === "user" ? [at] : [],
      );
      const target =
        direction < 0 ? starts.findLast((at) => at < current) : starts.find((at) => at > current);
      if (target !== undefined) handle.current?.scrollToIndex(target, "start");
      else if (direction > 0) handle.current?.jumpToTail();
    };
    control.scroll = (delta, unit) => handle.current?.scrollBy(delta, unit);
    control.top = () => handle.current?.scrollToIndex(0, "start");
    const index = idsRef.current.indexOf(savedAnchor.current?.messageId ?? "");
    if (index >= 0) handle.current?.scrollToIndex(index, "start");
    return () => {
      glide.current();
      control.jump = () => undefined;
      control.reveal = () => undefined;
      control.turn = () => undefined;
      control.scroll = () => undefined;
      control.top = () => undefined;
    };
  }, [client, control, paging]);

  // Sending a message is asking to see the answer: follow again, wherever the feed was left. The
  // reply, a tool card or an error card may arrive in the same update, so this looks for a new
  // request, not for a request in the last place.
  const request = useStore(client, (s) =>
    selectMessageIds(s, sessionId).findLast((id) => s.entities.messages[id]?.role === "user"),
  );
  const seen = useRef(request);
  useEffect(() => {
    if (seen.current === request) return;
    seen.current = request;
    if (request === undefined) return;
    // A page of older history can bring the first request of the list; nobody sent that one.
    if (client.get().entities.sessions[sessionId]?.historyIds?.includes(request) === true) return;
    // Aimed at the last item itself: it is placed once laid out, which a plain jump to the end
    // would not wait for.
    handle.current?.scrollToIndex(idsRef.current.length - 1, "end");
  }, [client, sessionId, request]);
  return (
    <div
      className="relative flex flex-1 flex-col min-h-0 w-full self-center select-text"
      style={{ maxWidth: `${layout.columnWidth}ch` }}
    >
      <VirtualFeed
        ref={handle}
        items={ids}
        getKey={(id) => id}
        renderItem={(id, at) => {
          return (
            <MessageItem
              client={client}
              messageId={id}
              group={groups[at]}
              fresh={!shown.has(id)}
              onShown={markShown}
              position={at}
            />
          );
        }}
        initialPosition={savedAnchor.current === undefined ? "tail" : "head"}
        onTailChange={(tail) => {
          // Back at the live end: a page still on its way is no longer wanted.
          if (tail && !atTailRef.current) paging?.cancel();
          atTailRef.current = tail;
          setAtTail(tail);
          remember();
        }}
        onVisibleRangeChange={(range) => {
          first.current = range.first;
          if (atTailRef.current) return;
          remember();
          paging?.onRange(idsRef.current, range);
        }}
        className={edge}
        aria-label="Transcript"
      />
      {!atTail && (
        <JumpPill unread={unreadSince(total, atLeave.current)} onPress={() => control.jump()} />
      )}
    </div>
  );
}

/** One empty list, so a missing session selects the same value every time. */
const NO_MESSAGES: readonly string[] = [];

/** The default `transcript` slot: the active session's messages, or the empty state. */
export function Transcript({
  client,
  app,
  actions,
  control,
  paging,
}: {
  client: ClientStore;
  app: AppStore;
  actions: ActionRegistry;
  control: TailControl;
  paging?: HistoryPaging;
}): ReactElement {
  const sessionId = useStore(client, (s) => s.activeSessionId);
  const {
    groupReplies: merge,
    groupChunk,
    foldCompacted,
    foldLabel,
  } = useEnvironment().config.transcript;
  const [grouper] = useState(createGrouper);
  // The session whose folded history the person opened; a newer compaction folds again.
  const [opened, setOpened] = useState<string>();
  const folded = useStore(client, (s) =>
    sessionId === undefined || !foldCompacted ? 0 : foldedBefore(s, selectMessageIds(s, sessionId)),
  );
  const open = opened === `${sessionId}:${folded}`;
  const groups = useStore(client, (s) => {
    const all = sessionId === undefined ? NO_MESSAGES : selectMessageIds(s, sessionId);
    return grouper(s, sessionId, folded > 0 && !open ? all.slice(folded) : all, merge, groupChunk);
  });
  if (sessionId === undefined || groups.length === 0) {
    return <EmptyState client={client} app={app} actions={actions} />;
  }
  return (
    <>
      {folded > 0 && !open && (
        <div className="flex flex-row justify-center shrink-0">
          <Button
            testId="transcript-fold"
            variant="quiet"
            size="compact"
            icon="chevronDown"
            iconOnly={false}
            label={foldLabel.replace("{count}", String(folded))}
            onPress={() => setOpened(`${sessionId}:${folded}`)}
          />
        </div>
      )}
      <Feed
        key={sessionId}
        client={client}
        sessionId={sessionId}
        groups={groups}
        control={control}
        paging={paging}
      />
    </>
  );
}
