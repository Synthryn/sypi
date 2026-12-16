import type { ReactElement } from "react";
import { filesChangedBy } from "../features/transcript/checkpoint-card.tsx";
import type { ClientState, ClientStore } from "../state/client-store.ts";
import { selectBlock, selectMessage, selectMessageIds } from "../state/selectors.ts";
import { Disclosure, ListItem, Muted, px } from "../ui/index.ts";
import { useClientSlice } from "./shell-client.ts";

export interface SidebarCheckpoint {
  readonly session: string;
  readonly turn: number;
  readonly title: string;
  readonly files: number;
}

/** Rows the group lists, newest first; the badge counts them all (the mockup shows 3 of 4). */
export const SIDEBAR_CHECKPOINT_ROWS = 3;

/** The turns of one session that changed files, newest first, each named by the prompt that started it. */
function checkpointsOf(state: ClientState, sessionId: string): SidebarCheckpoint[] {
  const found: SidebarCheckpoint[] = [];
  let turn = 0;
  let title = "";
  let files = 0;
  // A prompt stopped before any reply is not a turn: the next prompt takes its number.
  let answered = true;
  const close = (): void => {
    if (files > 0) found.unshift({ session: sessionId, turn: Math.max(1, turn), title, files });
    files = 0;
  };
  for (const id of selectMessageIds(state, sessionId)) {
    const message = selectMessage(state, id);
    if (message === undefined) continue;
    if (message.role === "user") {
      close();
      turn += answered ? 1 : 0;
      answered = false;
      const first = message.blockIds[0];
      title =
        (first === undefined ? "" : (selectBlock(state, first)?.text ?? ""))
          .split("\n")[0]
          ?.trim() ?? "";
    } else if (message.role === "assistant") {
      answered = true;
      files += filesChangedBy(state, message);
    }
  }
  close();
  return found;
}

/** The workspace's checkpoints: the active session's first, then every other session the client holds. */
function workspaceCheckpoints(state: ClientState): string {
  const ids = Object.keys(state.entities.sessions);
  const active = state.activeSessionId;
  const ordered = active === undefined ? ids : [active, ...ids.filter((id) => id !== active)];
  return JSON.stringify(ordered.flatMap((id) => checkpointsOf(state, id)));
}

/** The sidebar's Checkpoints group: one row per workspace turn that changed files; a line says so while there are none. */
export function CheckpointsGroup({
  client,
}: {
  readonly client: ClientStore | undefined;
}): ReactElement {
  const checkpoints = JSON.parse(
    useClientSlice(client, workspaceCheckpoints, "[]"),
  ) as readonly SidebarCheckpoint[];
  return (
    <Disclosure
      title="Checkpoints"
      defaultOpen
      indent={1}
      testId="sidebar-checkpoints"
      badge={<Muted size="xs">{String(checkpoints.length)}</Muted>}
    >
      {checkpoints.length === 0 && (
        <div data-testid="sidebar-checkpoints-empty" className={px(2)}>
          <Muted size="xs">None yet</Muted>
        </div>
      )}
      {checkpoints.slice(0, SIDEBAR_CHECKPOINT_ROWS).map((item) => (
        <ListItem
          key={`${item.session}:${item.turn}`}
          inset
          title={`Turn ${item.turn}${item.title === "" ? "" : ` \u00b7 ${item.title}`}`}
          testId={`sidebar-checkpoint-${item.turn}`}
          end={<Muted size="xs">{`${item.files}f`}</Muted>}
        />
      ))}
    </Disclosure>
  );
}
