import { useEffect, useState, type ReactElement } from "react";
import { filesChangedBy } from "../features/transcript/checkpoint-card.tsx";
import type { ClientState, ClientStore } from "../state/client-store.ts";
import { selectBlock, selectMessage, selectMessageIds } from "../state/selectors.ts";
import { useEnvironment } from "../theme/context.tsx";
import { useNoColor } from "../ui/no-color.ts";
import { Disclosure, ListRow, Muted, px } from "../ui/index.ts";
import { getCheckpointLoader, useClientSlice } from "./shell-client.ts";
import type { AppStore } from "../state/app-state.ts";
import type { SidebarCheckpoint } from "./workspace-checkpoints.ts";

/** Rows the group lists, newest first; the badge counts them all. */
const SIDEBAR_CHECKPOINT_ROWS = 3;

/** The turns of one session that changed files, newest first, each named by the prompt that started it. */
function checkpointsOf(state: ClientState, sessionId: string): SidebarCheckpoint[] {
  const found: SidebarCheckpoint[] = [];
  let turn = 0;
  let title = "";
  let files = 0;
  // Checkpoints are numbered in order: a stopped or text-only prompt earns none.
  const close = (): void => {
    if (files > 0) found.unshift({ session: sessionId, turn: (turn += 1), title, files });
    files = 0;
  };
  for (const id of selectMessageIds(state, sessionId)) {
    const message = selectMessage(state, id);
    if (message === undefined) continue;
    if (message.role === "user") {
      close();
      const first = message.blockIds[0];
      title =
        (first === undefined ? "" : (selectBlock(state, first)?.text ?? ""))
          .split("\n")[0]
          ?.trim() ?? "";
    } else if (message.role === "assistant") {
      files += filesChangedBy(state, message);
    }
  }
  close();
  return found;
}

let heldCache: { readonly keys: readonly unknown[]; readonly value: string } | undefined;

/** The checkpoints of the sessions the client holds (the active one first), and which sessions those are. */
function heldCheckpoints(state: ClientState): string {
  const { sessions, messages, toolCalls, blocks } = state.entities;
  const keys = [sessions, messages, toolCalls, blocks, state.activeSessionId];
  // Every store notification asks; the scan only reruns when something it reads changed identity.
  if (heldCache?.keys.every((key, index) => key === keys[index]) === true) return heldCache.value;
  const ids = Object.keys(sessions);
  const active = state.activeSessionId;
  const ordered = active === undefined ? ids : [active, ...ids.filter((id) => id !== active)];
  const held = ids.filter((id) => (sessions[id]?.messageIds.length ?? 0) > 0);
  const value = JSON.stringify({ held, found: ordered.flatMap((id) => checkpointsOf(state, id)) });
  heldCache = { keys, value };
  return value;
}

/**
 * The workspace's checkpoints: those of the sessions the client holds, then those of the newest
 * stored sessions it does not (they were never opened, so their turns are read from the runtime).
 */
export function CheckpointsGroup({
  app,
  client,
}: {
  readonly app: AppStore;
  readonly client: ClientStore | undefined;
}): ReactElement {
  const { theme } = useEnvironment();
  const noColor = useNoColor();
  const { held, found } = JSON.parse(
    useClientSlice(client, heldCheckpoints, '{"held":[],"found":[]}'),
  ) as { readonly held: readonly string[]; readonly found: readonly SidebarCheckpoint[] };
  const load = getCheckpointLoader(app);
  const activeId = useClientSlice(client, (state) => state.activeSessionId, undefined);
  const [saved, setSaved] = useState<readonly SidebarCheckpoint[]>([]);
  useEffect(() => {
    if (load === undefined) return;
    let alive = true;
    // An unavailable library leaves the held sessions' checkpoints.
    load()
      .then((items) => alive && setSaved(items))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [load, activeId]);
  const checkpoints = [...found, ...saved.filter((item) => !held.includes(item.session))];
  return (
    <Disclosure
      title="Checkpoints"
      defaultOpen
      indent={1}
      className="pt-row-1"
      testId="sidebar-checkpoints"
      badge={<Muted size="xs">{String(checkpoints.length)}</Muted>}
    >
      <div className={`flex flex-col pt-row-1 ${noColor ? "pl-col-2" : ""}`}>
        {checkpoints.length === 0 && (
          <div data-testid="sidebar-checkpoints-empty" className={px(3)}>
            <Muted size="xs">None yet</Muted>
          </div>
        )}
        {checkpoints.slice(0, SIDEBAR_CHECKPOINT_ROWS).map((item) => (
          <ListRow
            key={`${item.session}:${item.turn}`}
            plain="inset"
            title={`Turn ${item.turn}${item.title === "" ? "" : ` \u00b7 ${item.title}`}`}
            testId={`sidebar-checkpoint-${item.turn}`}
            accessory={<Muted size="xs">{`${item.files}f`}</Muted>}
          >
            <div className="flex flex-col flex-1 min-w-0 pl-col-2">
              <span className={`truncate text-ink ${theme.typography.body}`}>
                {`Turn ${item.turn}${item.title === "" ? "" : ` \u00b7 ${item.title}`}`}
              </span>
            </div>
          </ListRow>
        ))}
      </div>
    </Disclosure>
  );
}
