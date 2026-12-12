import type { RuntimeSession } from "./connect.ts";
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
    install: (token) => when((e) => e.install(token)),
    setEnabled: (id, enabled) => when((e) => e.setEnabled(id, enabled)),
    remove: (id, options) => when((e) => e.remove(id, options)),
    settleUpdate: (id, mode) =>
      when((e) => e.settleUpdate?.(id, mode) ?? Promise.resolve(failure("not available"))),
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

/** The stand-in session and the wait for the requests made through it. */
export interface PendingSession {
  readonly session: RuntimeSession;
  /** Resolves once every request made through the stand-in has been answered. */
  settled(): Promise<void>;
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
  // Without a session id the next runtime event names the active session.
  client.switchSession(sessionId);
  releaseNotices(client);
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
