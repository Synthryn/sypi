import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { useRenderContext, VirtualFeed, type VirtualFeedHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { buttonClass } from "../ui.tsx";
import { EmptyState } from "./empty.tsx";
import { createGrouper, type Group } from "./groups.ts";
import { MessageItem } from "./message.tsx";
import type { HistoryPaging } from "./paging.ts";

export const JUMP_ACTION = "transcript.jumpTail";

/** Lets the jump action reach the mounted feed; set by the view while it is mounted. */
export interface TailControl {
  jump: () => void;
  /** Scrolls the message `id` to the top of the feed; does nothing while it is not in the list. */
  reveal: (id: string) => void;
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
  const handle = useRef<VirtualFeedHandle>(null);
  const ids = groups.map((group) => group[0] ?? "");
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const first = useRef(0);
  const savedAnchor = useRef(client.get().ui[sessionId]?.scrollAnchor);
  const [atTail, setAtTail] = useState(savedAnchor.current === undefined);
  const atTailRef = useRef(atTail);

  const remember = useCallback(() => {
    const messageId = idsRef.current[first.current];
    client.setScrollAnchor(
      sessionId,
      atTailRef.current || messageId === undefined ? undefined : { messageId, offset: 0 },
    );
  }, [client, sessionId]);

  useEffect(() => {
    control.jump = () => handle.current?.jumpToTail();
    control.reveal = (id) => {
      const at = groupsRef.current.findIndex((group) => group.includes(id));
      if (at >= 0) handle.current?.scrollToIndex(at, "start");
    };
    const index = idsRef.current.indexOf(savedAnchor.current?.messageId ?? "");
    if (index >= 0) handle.current?.scrollToIndex(index, "start");
    return () => {
      control.jump = () => undefined;
      control.reveal = () => undefined;
    };
  }, [control]);

  // The viewport changed while the feed followed the tail: until the end is back (or the settings'
  // window passes) the feed returns to it whenever the new layout moves it away, unless the user
  // presses a key in the feed first.
  const followUntil = useRef(0);
  const stopFollowing = () => {
    followUntil.current = 0;
  };
  const { columns, rows } = useRenderContext().viewport;
  const resizeFollowMs = useEnvironment().config.transcript.resizeFollowMs;
  const sized = useRef(`${columns}x${rows}`);
  useEffect(() => {
    const size = `${columns}x${rows}`;
    if (sized.current === size) return;
    sized.current = size;
    const now = Date.now();
    if (atTailRef.current || now < followUntil.current) followUntil.current = now + resizeFollowMs;
  }, [columns, rows, resizeFollowMs]);

  // Sending a message is asking to see the answer: follow again, wherever the feed was left.
  const newest = ids.at(-1);
  const seen = useRef(newest);
  useEffect(() => {
    if (seen.current === newest) return;
    seen.current = newest;
    if (newest !== undefined && client.get().entities.messages[newest]?.role === "user") {
      // Aimed at the message itself: it is placed once laid out, which a plain jump to the end
      // would not wait for.
      handle.current?.scrollToIndex(idsRef.current.length - 1, "end");
    }
  }, [client, newest]);
  return (
    <div className="relative flex flex-1 flex-col min-h-0" onKeyDown={stopFollowing}>
      <VirtualFeed
        ref={handle}
        items={ids}
        getKey={(id) => id}
        renderItem={(id, at) => <MessageItem client={client} messageId={id} group={groups[at]} />}
        initialPosition={savedAnchor.current === undefined ? "tail" : "head"}
        onTailChange={(tail) => {
          if (tail) followUntil.current = 0;
          else if (Date.now() < followUntil.current) {
            // A resize or rewrap moved the end away from a viewport that was following it.
            handle.current?.jumpToTail();
            return;
          }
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
        aria-label="Transcript"
      />
      {!atTail && (
        <button
          className={`absolute bottom-0 right-3 z-10 ${buttonClass("primary", theme.radius.control)} ${theme.typography.body}`}
          onClick={() => control.jump()}
        >
          {config.transcript.jumpLabel}
        </button>
      )}
    </div>
  );
}

/** The default `transcript` slot: the active session's messages, or the empty state. */
/** One empty list, so a missing session selects the same value every time. */
const NO_MESSAGES: readonly string[] = [];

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
  const merge = useEnvironment().config.transcript.groupReplies;
  const [grouper] = useState(createGrouper);
  const groups = useStore(client, (s) =>
    grouper(
      s,
      sessionId,
      sessionId === undefined ? NO_MESSAGES : selectMessageIds(s, sessionId),
      merge,
    ),
  );
  if (sessionId === undefined || groups.length === 0) {
    return <EmptyState client={client} app={app} actions={actions} />;
  }
  return (
    <Feed
      key={sessionId}
      client={client}
      sessionId={sessionId}
      groups={groups}
      control={control}
      paging={paging}
    />
  );
}
