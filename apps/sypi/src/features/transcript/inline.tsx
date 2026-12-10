import { useEffect, useState, type ReactElement } from "react";
import { Scrollback, useApp } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { EmptyState } from "./empty.tsx";
import { createGrouper, type Group } from "./groups.ts";
import { MessageItem } from "./message.tsx";

const NO_MESSAGES: readonly string[] = [];

/**
 * How far each client's scrollback is written. A page that takes the transcript's place unmounts
 * it; coming back must not write the same turns into the terminal again.
 */
const writtenUpTo = new WeakMap<ClientStore, { readonly epoch: string; readonly count: number }>();

/** A piece of the turn that can no longer change: none of its tool calls is still running. */
function settled(state: ClientState, group: Group): boolean {
  return group.every((id) =>
    (state.entities.messages[id]?.toolCallIds ?? []).every(
      (call) => state.entities.toolCalls[call]?.status !== "running",
    ),
  );
}

/**
 * How many groups are final: everything before the running turn, then the turn's pieces up to the
 * first one still in motion. The newest piece stays live until the run ends.
 */
function finishedCount(state: ClientState, sessionId: string, groups: readonly Group[]): number {
  const session = state.entities.sessions[sessionId];
  if (state.entities.runs[session?.runIds.at(-1) ?? ""]?.status !== "running") return groups.length;
  const request = groups.findLastIndex((g) => state.entities.messages[g[0] ?? ""]?.role === "user");
  let done = request + 1;
  while (done < groups.length - 1 && settled(state, groups[done] ?? [])) done += 1;
  return done;
}

/**
 * The Minimal `transcript` slot: finished messages are written once into the terminal's own
 * scrollback; only the turn still in motion stays in the footer, its newest rows in view.
 */
export function InlineTranscript({
  client,
  app,
  actions,
}: {
  client: ClientStore;
  app: AppStore;
  actions: ActionRegistry;
}): ReactElement {
  const terminal = useApp();
  const sessionId = useStore(client, (s) => s.activeSessionId);
  const { groupReplies: merge, groupChunk, columnWidth } = useEnvironment().config.transcript;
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
    sessionId === undefined ? 0 : finishedCount(s, sessionId, groups),
  );
  // Written scrollback cannot change: another session, a cleared one or older history loaded in
  // front starts over on a cleared screen, before anything of the new list is written.
  const epoch = `${sessionId ?? ""}\n${groups[0]?.[0] ?? ""}`;
  const [written, setWritten] = useState(epoch);
  // What an earlier mount already wrote for this list; the `<Scrollback>` starts after it.
  const [origin, setOrigin] = useState(() => writtenUpTo.get(client) ?? { epoch, count: 0 });
  const from = origin.epoch === epoch ? origin.count : 0;
  const upTo = Math.max(from, finished);
  useEffect(() => {
    if (written === epoch) writtenUpTo.set(client, { epoch, count: upTo });
  }, [client, epoch, written, upTo]);
  useEffect(() => {
    if (written === epoch) return undefined;
    let current = true;
    setOrigin({ epoch: "", count: 0 }); // the screen is cleared: nothing of any list is written
    void terminal
      .clearScrollback()
      .catch(() => undefined) // a plain screen has no scrollback to clear
      .finally(() => {
        if (current) setWritten(epoch);
      });
    return () => {
      current = false;
    };
  }, [terminal, epoch, written]);
  if (sessionId === undefined || groups.length === 0) {
    return <EmptyState client={client} app={app} actions={actions} />;
  }
  const width = { maxWidth: `${columnWidth}ch` };
  const item = (group: Group, at: number): ReactElement => (
    <MessageItem client={client} messageId={group[0] ?? ""} group={group} position={at} />
  );
  return (
    <div className="flex flex-col min-h-0 w-full">
      {written === epoch && (
        <Scrollback key={epoch} items={groups.slice(from, upTo)}>
          {(group, at) => (
            // Full width on the theme's background: the rows above the footer read as one surface.
            <div className="flex flex-col w-full bg-background">
              <div className="flex flex-col w-full" style={width}>
                {item(group, from + at)}
              </div>
            </div>
          )}
        </Scrollback>
      )}
      <div className="flex flex-col justify-end min-h-0 overflow-hidden w-full" style={width}>
        {groups.slice(upTo).map((group, at) => (
          <div key={group[0] ?? at} className="flex flex-col shrink-0">
            {item(group, upTo + at)}
          </div>
        ))}
      </div>
    </div>
  );
}
