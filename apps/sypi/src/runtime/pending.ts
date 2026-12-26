import type { RuntimeSession } from "./connect.ts";
import type { ResumeRequest } from "./launch-args.ts";
import { failure, type ControlResult } from "./control.ts";
import { unavailableDestinations } from "./destinations.ts";
import type { ExtensionsSource } from "./extensions.ts";
import { unavailableGrants } from "./grants.ts";
import { unavailableMcp } from "./mcp.ts";
import { unavailableMemory } from "./memory.ts";
import type { ModelsSource } from "./models.ts";
import { unavailableProfileEditor } from "./profile-editor.ts";
import type { TransferSource } from "./profile-transfer.ts";
import { noWorkQuit } from "./quit.ts";
import { unavailableSkills } from "./skill-settings.ts";
import { createQueueSource } from "./queue.ts";
import { createSubagentSource } from "./subagents.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { Entities } from "../state/entities.ts";
import { withoutMessage } from "../state/history.ts";
import { postNotice } from "../state/notice.ts";
import { createSubscriptionSource } from "./subscription.ts";

/** The extension manager of the runtime that is still starting: each call waits for it instead of refusing. */
function extensionsWhenReady(ready: Promise<RuntimeSession>): ExtensionsSource {
  const when = <T extends ControlResult | { ok: false; reason: string }>(
    run: (real: ExtensionsSource) => Promise<T>,
  ) =>
    ready.then(
      (real) => run(real.extensions),
      (error: unknown) => failure(error),
    );
  return {
    list: () => when((e) => e.list()),
    review: (target) => when((e) => e.review(target)),
    install: (token, options) => when((e) => e.install(token, options)),
    setEnabled: (id, enabled) => when((e) => e.setEnabled(id, enabled)),
    remove: (id, options) => when((e) => e.remove(id, options)),
    settleUpdate: (id, mode) =>
      when(
        (e) =>
          e.settleUpdate?.(id, mode) ?? Promise.resolve<ControlResult>(failure("not available")),
      ),
    resources: () =>
      ready.then(
        (real) => real.extensions.resources?.() ?? [],
        () => [],
      ),
  };
}

/**
 * The models and accounts of the runtime that is still starting: a sign-in or an effort change made
 * while it connects waits for it, so only a runtime that really manages none refuses. The provider's
 * agent program and providers file stay absent: the screens ask for them after a listing answered,
 * when the real session has replaced this one.
 */
function modelsWhenReady(ready: Promise<RuntimeSession>): ModelsSource {
  const when = <T extends ControlResult | { ok: false; reason: string }>(
    run: (real: ModelsSource) => Promise<T>,
  ) =>
    ready.then(
      (real) => run(real.models),
      (error: unknown) => failure(error),
    );
  const read = <T>(run: (real: ModelsSource) => Promise<T | undefined>) =>
    ready.then(
      (real) => run(real.models),
      () => undefined,
    );
  return {
    current: () => read((m) => m.current()),
    models: () => when((m) => m.models()),
    select: (entry, controls, asDefault) => when((m) => m.select(entry, controls, asDefault)),
    saveAsDefault: () => when((m) => m.saveAsDefault()),
    refs: (entry) => when((m) => m.refs(entry)),
    controls: () => read((m) => m.controls()),
    providers: () => when((m) => m.providers()),
    begin: (provider, account) => when((m) => m.begin(provider, account)),
    finish: (loginId, code) => when((m) => m.finish(loginId, code)),
    cancel: (loginId) => when((m) => m.cancel(loginId)),
    apiKey: (provider, account, key) => when((m) => m.apiKey(provider, account, key)),
    signOut: (credentialId) => when((m) => m.signOut(credentialId)),
  };
}

/** Profile transfer of the runtime that is still starting: onboarding opens before it is ready, so each call waits for it. */
function transferWhenReady(ready: Promise<RuntimeSession>): TransferSource {
  const when =
    <A extends unknown[], T>(run: (real: TransferSource, ...args: A) => Promise<T>) =>
    (...args: A) =>
      ready.then(
        (real) => run(real.admin.transfer, ...args),
        (error: unknown) => failure(error),
      );
  return {
    exportPreview: when((t, id: string) => t.exportPreview(id)),
    previewImport: when((t, path: string) => t.previewImport(path)),
    scanSources: when((t, folder?: string) => t.scanSources(folder)),
    previewItems: when((t, items: Parameters<TransferSource["previewItems"]>[0]) =>
      t.previewItems(items),
    ),
    confirmImport: when(
      (t, view: Parameters<TransferSource["confirmImport"]>[0], name: string, serve?: boolean) =>
        t.confirmImport(view, name, serve),
    ),
  };
}

export interface PendingSession {
  readonly session: RuntimeSession;
  /** Resolves once every request made through the stand-in has been answered. */
  settled(): Promise<void>;
}

let heldSeq = 0;

/** A message shown before the runtime had it; `known` is the message table when it was sent. */
interface HeldMessage {
  readonly id: string;
  readonly known: Entities["messages"];
}

/** Held messages by store, oldest first, until the session that took them shows its own copy. */
const holding = new WeakMap<ClientStore, HeldMessage[]>();

/**
 * Shows a message sent before the runtime attached in the stand-in's transcript, so Enter visibly
 * sent it; returns how to take it back. It moves with the screen to the session launch adopts and
 * stays until that session shows its own copy (`adoptSession`), so no frame drops it.
 * The composer holds it, not the stand-in's control: the send chain in front of that control waits
 * for the runtime's models before the message reaches it.
 */
export function holdMessage(client: ClientStore, text: string): () => void {
  client.flush(); // queued events first, so the cursor is current
  const entry: HeldMessage = { id: `held-${++heldSeq}`, known: client.get().entities.messages };
  holding.set(client, [...(holding.get(client) ?? []), entry]);
  const cursor = client.get().entities.sessions[CONNECTING_SESSION]?.cursor ?? 0;
  const messageId = entry.id;
  const sessionId = CONNECTING_SESSION;
  client.push(
    { type: "message.started", sessionId, seq: cursor + 1, messageId, role: "user" },
    {
      type: "block.delta",
      sessionId,
      seq: cursor + 2,
      messageId,
      blockId: `${messageId}:text`,
      kind: "text",
      text,
    },
  );
  client.flush(); // in the same frame as the composer emptying, not the next one
  return () => {
    holding.set(
      client,
      (holding.get(client) ?? []).filter((held) => held !== entry),
    );
    const shownIn = client.get().entities.messages[messageId]?.sessionId ?? sessionId;
    client.withdraw(shownIn, messageId);
  };
}

/**
 * Moves the held messages into `target` and takes each out once `target` shows the runtime's own
 * copy: the user messages it gained since the send, matched oldest first (sends go one at a time).
 */
function handOver(client: ClientStore, target: string): void {
  if ((holding.get(client) ?? []).length === 0) return;
  client.flush();
  client.set((state) => {
    const from = state.entities.sessions[CONNECTING_SESSION];
    const moving = (holding.get(client) ?? []).map((held) => held.id);
    const to = state.entities.sessions[target] ?? {
      id: target,
      title: "",
      messageIds: [],
      runIds: [],
      cursor: 0,
    };
    const messages = { ...state.entities.messages };
    for (const id of moving) {
      const message = messages[id];
      if (message !== undefined) messages[id] = { ...message, sessionId: target };
    }
    const sessions = {
      ...state.entities.sessions,
      [target]: { ...to, messageIds: [...to.messageIds, ...moving] },
    };
    if (from !== undefined)
      sessions[CONNECTING_SESSION] = {
        ...from,
        messageIds: from.messageIds.filter((id) => !moving.includes(id)),
      };
    return { ...state, entities: { ...state.entities, messages, sessions } };
  });
  /** Replayed copies already matched to a held message: each stands for one send only. */
  const claimed = new Set<string>();
  const settle = (): void => {
    const entities = client.get().entities;
    const session = entities.sessions[target];
    const history = new Set(session?.historyIds); // saved messages are not the send's copy
    const own = (session?.messageIds ?? []).filter(
      (id) =>
        entities.messages[id]?.role === "user" &&
        !id.startsWith("held-") &&
        !history.has(id) &&
        !claimed.has(id),
    );
    const held = holding.get(client) ?? [];
    /** Held id → the runtime's copy that replaces it, in the held message's place. */
    const replaced = new Map<string, string>();
    let next = 0;
    for (const entry of held) {
      const at = own.findIndex((id, index) => index >= next && entry.known[id] === undefined);
      const copy = own[at];
      if (copy === undefined) continue;
      replaced.set(entry.id, copy);
      claimed.add(copy);
      next = at + 1;
    }
    if (replaced.size === 0) return;
    holding.set(
      client,
      held.filter((entry) => !replaced.has(entry.id)),
    );
    const copies = new Set(replaced.values());
    client.set((state) => {
      const order = (state.entities.sessions[target]?.messageIds ?? [])
        .filter((id) => !copies.has(id))
        .map((id) => replaced.get(id) ?? id);
      let after = state.entities;
      for (const id of replaced.keys()) after = withoutMessage(after, target, id);
      const shown = after.sessions[target];
      if (shown === undefined) return state;
      const sessions = { ...after.sessions, [target]: { ...shown, messageIds: order } };
      return { ...state, entities: { ...after, sessions } };
    });
  };
  // The screen moving to `target` (`adoptSession`) is the first change it checks.
  const stop = client.subscribe(() => {
    if ((holding.get(client) ?? []).length === 0) stop();
    else settle();
  });
}

/**
 * The session the screen holds while the runtime is still starting: it has no runtime facts, and
 * everything that must reach the runtime (a prompt, a shell line, a stop, an approval, the user's
 * policy) waits for `ready` and goes to the real session. Panels over the runtime's catalogues
 * say "unavailable" until the real session replaces this one (`withWorkspaceSwitch`'s `pending`).
 */
export function pendingSession(workspace: string, ready: Promise<RuntimeSession>): PendingSession {
  const inflight = new Set<Promise<unknown>>();
  const later = <T extends ControlResult>(run: (real: RuntimeSession) => Promise<T>) => {
    const answer = ready.then(run, (error: unknown) => failure(error));
    inflight.add(answer);
    void answer.finally(() => inflight.delete(answer));
    return answer;
  };
  const session: RuntimeSession = {
    status: { profile: "", workspace },
    sessionId: undefined,
    control: {
      send: (text, attachments, images) =>
        later((real) => real.control.send(text, attachments, images)),
      shell: (command, addToContext) => later((real) => real.control.shell(command, addToContext)),
      stop: () => later((real) => real.control.stop()),
      approve: (id, choice, pattern, review) =>
        later((real) => real.control.approve(id, choice, pattern, review)),
    },
    subscription: createSubscriptionSource(),
    subagents: createSubagentSource(),
    queue: createQueueSource(),
    exit: noWorkQuit(),
    memory: unavailableMemory(),
    mcp: unavailableMcp(),
    extensions: extensionsWhenReady(ready),
    skills: () => unavailableSkills(),
    models: modelsWhenReady(ready),
    admin: {
      editor: unavailableProfileEditor(),
      grants: unavailableGrants(),
      destinations: unavailableDestinations(),
      transfer: transferWhenReady(ready),
    },
    setPolicy: (policy) => later((real) => real.setPolicy(policy)),
    detach: () => Promise.resolve({ ok: false, reason: "the runtime is still starting" }),
    close: () =>
      ready.then(
        (real) => real.close(),
        () => undefined,
      ),
  };
  return {
    session,
    settled: async () => void (await Promise.allSettled(inflight)),
  };
}

/** The session id the screen types into while the runtime has not said which session it serves. */
export const CONNECTING_SESSION = "connecting";

/**
 * Puts the screen on the stand-in session. While `--continue` or `--resume` loads it says so, rather
 * than showing a new session and its welcome.
 */
export function showStandIn(client: ClientStore, resume: ResumeRequest | undefined): void {
  client.switchSession(CONNECTING_SESSION);
  if (resume === undefined || resume.kind === "pick") return;
  const title = "Opening session ...";
  client.push({ type: "session.opened", sessionId: CONNECTING_SESSION, seq: 1, title });
  postNotice(client, title);
  client.flush();
}

/**
 * Moves the screen from the stand-in session to the one the runtime opened: it becomes the active
 * session and takes over the draft and the attachments (`carry`) made before the runtime attached.
 */
export function adoptSession(
  client: ClientStore,
  sessionId: string | undefined,
  carry: readonly { move(from: string, to: string): void }[],
): void {
  const typed = client.get().ui[CONNECTING_SESSION]?.draft ?? "";
  if (sessionId !== undefined && typed !== "" && (client.get().ui[sessionId]?.draft ?? "") === "") {
    client.setDraft(sessionId, typed);
  }
  client.setDraft(CONNECTING_SESSION, "");
  if (sessionId !== undefined)
    for (const drafts of carry) drafts.move(CONNECTING_SESSION, sessionId);
  if (sessionId !== undefined) handOver(client, sessionId);
  // Without a session id the next runtime event names the active session.
  client.switchSession(sessionId);
  if (sessionId !== undefined) dropStandIn(client);
  releaseNotices(client);
}

/** The stand-in's transcript and title, so the session list does not keep a row for it. */
function dropStandIn(client: ClientStore): void {
  client.flush();
  client.set((state) => {
    const stand = state.entities.sessions[CONNECTING_SESSION];
    if (stand === undefined) return state;
    let entities = state.entities;
    for (const id of stand.messageIds) entities = withoutMessage(entities, CONNECTING_SESSION, id);
    const { [CONNECTING_SESSION]: _dropped, ...sessions } = entities.sessions;
    return { ...state, entities: { ...entities, sessions } };
  });
}

/** Notices posted while the screen was on the stand-in session, waiting for the session that replaces it. */
const held = new WeakMap<ClientStore, string[]>();

/**
 * `postNotice`, except that while the screen is on the stand-in session the notice waits for the
 * session launch adopts: the stand-in's transcript is dropped, not carried over.
 */
export function postNoticeWhenOpen(client: ClientStore, text: string): void {
  if (client.get().activeSessionId !== CONNECTING_SESSION) return postNotice(client, text);
  held.set(client, [...(held.get(client) ?? []), text]);
}

function releaseNotices(client: ClientStore): void {
  const texts = held.get(client);
  if (texts === undefined) return;
  held.delete(client);
  let done = false;
  const post = (): boolean => {
    const active = client.get().activeSessionId;
    if (done || active === undefined || active === CONNECTING_SESSION) return done;
    done = true;
    for (const text of texts) postNotice(client, text);
    return true;
  };
  if (post()) return;
  const stop = client.subscribe(() => {
    if (post()) stop();
  });
}

/** The session a key or a finished paste acts on: a render still on the stand-in belongs to the one that replaced it. */
export function liveSessionId(client: ClientStore, sessionId: string): string {
  const active = client.get().activeSessionId;
  return sessionId === CONNECTING_SESSION && active !== undefined ? active : sessionId;
}
