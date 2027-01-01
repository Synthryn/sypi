import { isRecord } from "../../../../protocol/src/value-guards.ts";
import type {
  SessionCatalogQuery,
  SessionCatalogRow,
} from "../../../../protocol/src/session-catalog.ts";
import type { RuntimeContext } from "./context.ts";
import {
  EVENT_RULES,
  METHOD_RULES,
  type RuntimeEvent,
  type RuntimeMethod,
} from "./private-rules.ts";
import { historyScope } from "./session-state.ts";

// What goes on in a private session is known only to the windows that are, or were, in it. For
// every other window it reads as nothing: no message, no count, no id.

export function markPrivate(ctx: RuntimeContext, sessionId: string): void {
  ctx.privateWork.set(sessionId, sessionId);
}

/**
 * Counts `id`, a run, a session or a plugin's question that came from `from`, to the private session
 * `from` belongs to.
 */
export function joinPrivate(ctx: RuntimeContext, id: string, from: string): void {
  const owner = ctx.privateWork.get(from);
  if (owner !== undefined) ctx.privateWork.set(id, owner);
}

/** Tells whether the window on `connectionId` may know of a session, a run or a plugin's question. */
export function knownTo(
  ctx: RuntimeContext,
  connectionId: string,
): (id: string | undefined) => boolean {
  const answers = new Map<string, boolean>();
  return (id) => {
    const owner = id === undefined ? undefined : ctx.privateWork.get(id);
    if (owner === undefined) return true;
    let known = answers.get(owner);
    if (known === undefined) answers.set(owner, (known = wasIn(ctx, connectionId, owner)));
    return known;
  };
}

const showsOrOpened = (ctx: RuntimeContext, connectionId: string, owner: string): boolean =>
  ctx.windows.get(connectionId)?.session.identity.sessionId === owner ||
  ctx.openedSessions.get(connectionId)?.has(owner) === true;

function wasIn(ctx: RuntimeContext, connectionId: string, owner: string): boolean {
  if (showsOrOpened(ctx, connectionId, owner)) return true;
  // One that came back after losing its connection knows what it sent before, and is the window
  // behind the lost connection even while the runtime has not seen that one end.
  const client = ctx.clientInstances.get(connectionId);
  if (client === undefined) return false;
  for (const [id, other] of ctx.clientInstances)
    if (other === client && showsOrOpened(ctx, id, owner)) return true;
  for (const receipts of [ctx.visibleQueue, ctx.recentTerminal])
    for (const { scope } of receipts.values())
      if (scope.clientId === client && ctx.privateWork.get(scope.identity.sessionId) === owner)
        return true;
  return false;
}

/** Whether another window is in the private session, so this one does not learn that it exists. */
export function hiddenFrom(ctx: RuntimeContext, connectionId: string, sessionId: string): boolean {
  if (knownTo(ctx, connectionId)(sessionId)) return false;
  const owner = ctx.privateWork.get(sessionId) ?? sessionId;
  for (const { session } of ctx.windows.values())
    if (session.identity.sessionId === owner) return true;
  for (const opened of ctx.openedSessions.values()) if (opened.has(owner)) return true;
  return false;
}

/**
 * The private sessions, with their helper agents, that the window on `connectionId` may not search:
 * also those left behind, which it lists only so that the person can delete them.
 */
export async function privateElsewhere(
  ctx: RuntimeContext,
  connectionId: string,
): Promise<ReadonlySet<string>> {
  const known = knownTo(ctx, connectionId);
  const all = await ctx.journal.privateSessions(historyScope(ctx.stateDirectory));
  return new Set(
    all.flatMap(({ id, owner }) => (ctx.privateWork.has(owner) && known(owner) ? [] : [id])),
  );
}

/** Whether a run in `sessionId` may read of `id`, a run or a session: not when that is another private one's. */
export function sharesWith(ctx: RuntimeContext, id: string, sessionId: string): boolean {
  const owner = ctx.privateWork.get(id);
  return owner === undefined || owner === ctx.privateWork.get(sessionId);
}

/** The rows a window lists. One a private run left behind stays, to be deleted, without its queue. */
export function listedRows(
  ctx: RuntimeContext,
  connectionId: string,
  rows: readonly SessionCatalogRow[],
  recovery: SessionCatalogQuery["recovery"],
): SessionCatalogRow[] {
  // An older client cannot read the mark, and would offer the session as an ordinary one.
  if (ctx.olderClients.has(connectionId)) return rows.filter((row) => row.private !== true);
  const known = knownTo(ctx, connectionId);
  return rows.flatMap((row) => {
    const { sessionId } = row.identity;
    if (known(sessionId)) return [row];
    if (hiddenFrom(ctx, connectionId, sessionId)) return [];
    const shown = row.recovery === "pending" ? "outcome-unknown" : row.recovery;
    return recovery === null || recovery === shown ? [{ ...row, recovery: shown }] : [];
  });
}

const NAMES = [
  ["sessionId"],
  ["runId"],
  ["identity", "sessionId"],
  ["scope", "identity", "sessionId"],
  ["execution", "runId"],
  ["target", "runId"],
  ["target", "execution", "runId"],
  ["approval", "execution", "runId"],
  ["activeStop", "identity", "sessionId"],
  ["activeStop"], // null when nothing runs
  ["snapshot", "session", "id"],
];

/** Where a question is named. One that is known to belong to a private session counts as naming it. */
const QUESTIONS = [["approvalId"], ["approval", "approvalId"]];

/** The sessions and runs the parameters of a request or a notification name; null where they say none. */
const subjects = (params: unknown) => read(params, NAMES);

function read(params: unknown, paths: readonly (readonly string[])[]): (string | null)[] {
  return paths.flatMap((path) => {
    let value = params;
    for (const key of path) value = isRecord(value) ? value[key] : undefined;
    return typeof value === "string" || value === null ? [value] : [];
  });
}

/** Whether a request names a session, or a run in one, that its window must not learn of. */
export function refusedFor(
  ctx: RuntimeContext,
  connectionId: string,
  method: RuntimeMethod,
  params: unknown,
): boolean {
  return (
    ctx.privateWork.size > 0 &&
    METHOD_RULES.get(method) !== "filtered" &&
    [...subjects(params), ...read(params, QUESTIONS)].some(
      (id) => id !== null && hiddenFrom(ctx, connectionId, id),
    )
  );
}

/**
 * Tells which windows a notification sent to all of them may reach; `of` is the session it is about
 * when the sender knows. Undefined when it should name one and does not: then none may have it.
 */
export function audience(
  ctx: RuntimeContext,
  event: RuntimeEvent,
  params: unknown,
  of: string | undefined,
): ((connectionId: string) => boolean) | undefined {
  if (EVENT_RULES.get(event) === "none") return () => true;
  const named = of === undefined ? subjects(params) : [of];
  if (named.length === 0) return undefined;
  const all = [...named, ...read(params, QUESTIONS)];
  return (connectionId) => {
    const known = knownTo(ctx, connectionId);
    return all.every((id) => id === null || known(id));
  };
}
