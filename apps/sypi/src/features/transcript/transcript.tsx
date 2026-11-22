import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { VirtualFeed, type VirtualFeedHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MessageItem } from "./message.tsx";
import type { HistoryPaging } from "./paging.ts";

export const JUMP_ACTION = "transcript.jumpTail";

/** Lets the jump action reach the mounted feed; set by the view while it is mounted. */
export interface TailControl {
  jump: () => void;
  /** Scrolls the message `id` to the top of the feed; does nothing while it is not in the list. */
  reveal: (id: string) => void;
}

interface FeedKeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
}

/** `ctrl+end` style chords against a key event, modifier order and case ignored. */
function chordMatches(event: FeedKeyEvent, chords: readonly string[]): boolean {
  const pressed = [...event.modifiers.map((m) => m.toLowerCase()), event.key.toLowerCase()]
    .toSorted()
    .join("+");
  return chords.some((chord) => chord.toLowerCase().split("+").toSorted().join("+") === pressed);
}

function Feed({
  client,
  sessionId,
  ids,
  actions,
  control,
  paging,
}: {
  client: ClientStore;
  sessionId: string;
  ids: readonly string[];
  actions: ActionRegistry;
  control: TailControl;
  paging: HistoryPaging | undefined;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const handle = useRef<VirtualFeedHandle>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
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
      const at = idsRef.current.indexOf(id);
      if (at >= 0) handle.current?.scrollToIndex(at, "start");
    };
    const index = idsRef.current.indexOf(savedAnchor.current?.messageId ?? "");
    if (index >= 0) handle.current?.scrollToIndex(index, "start");
    return () => {
      control.jump = () => undefined;
      control.reveal = () => undefined;
    };
  }, [control]);

  const jumpChords = () => actions.get(JUMP_ACTION)?.keys ?? [];
  return (
    <div
      className="relative flex flex-1 flex-col min-h-0"
      onKeyDown={(event) => {
        if (!chordMatches(event, jumpChords())) return;
        event.preventDefault();
        control.jump();
      }}
    >
      <VirtualFeed
        ref={handle}
        items={ids}
        getKey={(id) => id}
        renderItem={(id) => <MessageItem client={client} messageId={id} />}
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
        aria-label="Transcript"
      />
      {!atTail && (
        <button
          className={`absolute bottom-0 right-2 z-10 bg-accent text-on-accent px-2 ${theme.radius.control} ${theme.typography.chrome}`}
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
  actions,
  control,
  paging,
}: {
  client: ClientStore;
  actions: ActionRegistry;
  control: TailControl;
  paging?: HistoryPaging;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const sessionId = useStore(client, (s) => s.activeSessionId);
  const ids = useStore(client, (s) =>
    sessionId === undefined ? NO_MESSAGES : selectMessageIds(s, sessionId),
  );
  if (sessionId === undefined || ids.length === 0) {
    return (
      <div
        className={`flex flex-1 flex-col items-center justify-center ${theme.spacing[config.density].pad}`}
      >
        <span className={`${theme.typography.body} text-subtle`}>
          {config.labels.emptyTranscript}
        </span>
      </div>
    );
  }
  return (
    <Feed
      key={sessionId}
      client={client}
      sessionId={sessionId}
      ids={ids}
      actions={actions}
      control={control}
      paging={paging}
    />
  );
}
