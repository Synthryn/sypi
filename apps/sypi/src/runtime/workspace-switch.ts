import { type ControlResult, type PluginOpenFile, type RuntimeControl } from "./control.ts";
import type { DirectoryResult } from "./directory-result.ts";
import type { ClientStore } from "../state/client-store.ts";
import { postNoticeWhenOpen } from "./pending.ts";
import type { RuntimeSession } from "./connect.ts";
import type { ProfileEditorSource } from "./profile-editor.ts";
import type { PluginFailure, PluginPermissionAnswer } from "./plugin-outcomes.ts";
import { createStore } from "../state/create-store.ts";
import type { SubscriptionSource } from "./subscription.ts";
import type { SubagentSource } from "./subagents.ts";
import type { QueueSource } from "./queue.ts";
import type { LeftoverSource, LeftoverView } from "./leftovers.ts";
import { unavailableMcpContext } from "./mcp-context.ts";
import { pendingPluginProfile, unavailablePluginProfile } from "./plugin-profile.ts";
import { unavailablePluginSecrets } from "./plugin-secrets.ts";
import { noPluginViews } from "./plugin-views.ts";
import { showReplacement } from "./named-session.ts";

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const fireAll = (listeners: ReadonlySet<() => void>): void => {
  for (const listener of listeners) listener();
};

/** An object that always speaks for whatever `get` returns now; `own` replaces named members. */
function follow<T extends object>(get: () => T, own: Partial<T> = {}): T {
  return new Proxy({} as T, {
    get(_target, key) {
      if (Object.hasOwn(own, key)) return Reflect.get(own, key);
      const current = get();
      const value: unknown = Reflect.get(current, key);
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}

/**
 * A runtime serves one directory. Moving a session therefore means leaving that runtime (it exits
 * once this client is gone) and attaching to one that serves the new directory. Everything that
 * holds the returned session keeps working across the move: the control and the status always
 * speak for the runtime currently attached.
 *
 * When the new directory cannot be opened the previous one is reopened, so a failed move never
 * leaves the client without a runtime.
 */
export function withWorkspaceSwitch(options: {
  readonly initial: RuntimeSession;
  /** Attach to (starting if needed) the runtime serving `workspace`, in `sessionId` when given. */
  readonly open: (workspace: string, sessionId?: string) => Promise<RuntimeSession>;
  /** Rejects when a move to `workspace` is not allowed; asked before the current runtime is left. */
  readonly admit?: (workspace: string) => Promise<void>;
  /** Resolves once the runtime that was left has exited. */
  readonly released: () => Promise<void>;
  /**
   * `initial` is a stand-in while this resolves; the real session is then attached as a move
   * would. A rejection is the caller's to report: the stand-in stays.
   */
  readonly pending?: Promise<RuntimeSession>;
  /** The transcript a lost connection is reported in. */
  readonly notices?: ClientStore;
}): RuntimeSession {
  let current = options.initial;
  let moving = false;
  const listeners = new Set<() => void>();
  const fire = (): void => {
    for (const listener of listeners) listener();
  };
  const openUrlListeners = new Set<(url: string) => void>();
  const handoffListeners = new Set<(note: string) => void>();
  const fireHandoff = (note: string): void => {
    for (const listener of handoffListeners) listener(note);
  };
  const fireOpenUrl = (url: string): void => {
    for (const listener of openUrlListeners) listener(url);
  };
  const openFileListeners = new Set<(request: PluginOpenFile) => void>();
  const fireOpenFile = (request: PluginOpenFile): void => {
    for (const listener of openFileListeners) listener(request);
  };
  const permissionListeners = new Set<(answer: PluginPermissionAnswer) => void>();
  const firePermission = (answer: PluginPermissionAnswer): void => {
    for (const listener of permissionListeners) listener(answer);
  };
  const failureListeners = new Set<(failure: PluginFailure) => void>();
  const fireFailure = (failure: PluginFailure): void => {
    for (const listener of failureListeners) listener(failure);
  };
  let unsubscribe = current.control.onContextChanged?.(fire);
  let unsubscribeFailures = current.control.onPluginFailure?.(fireFailure);
  let unsubscribeOpenFile = current.control.onPluginOpenFile?.(fireOpenFile);
  let unsubscribeOpenUrl = current.control.onPluginOpenUrl?.(fireOpenUrl);
  let unsubscribeHandoff = current.control.onPluginHandoff?.(fireHandoff);
  let unsubscribePermission = current.control.onPluginPermission?.(firePermission);
  // The pauses and agents shown always mirror the runtime currently attached.
  const pauses = createStore(current.subscription.pauses.get());
  const agents = createStore(current.subagents.agents.get());
  const queued = createStore(current.queue.view.get());
  const outside = createStore(current.queue.outside.get());
  const leftoverItems = createStore<readonly LeftoverView[]>(current.leftovers?.items.get() ?? []);
  let unmirror: (() => void)[] = [];
  const mirror = (next: RuntimeSession): void => {
    for (const stop of unmirror) stop();
    pauses.set(next.subscription.pauses.get());
    agents.set(next.subagents.agents.get());
    queued.set(next.queue.view.get());
    outside.set(next.queue.outside.get());
    leftoverItems.set(next.leftovers?.items.get() ?? []);
    unmirror = [
      next.leftovers?.items.subscribe(() => leftoverItems.set(next.leftovers?.items.get() ?? [])) ??
        (() => undefined),
      next.subscription.pauses.subscribe(() => pauses.set(next.subscription.pauses.get())),
      next.subagents.agents.subscribe(() => agents.set(next.subagents.agents.get())),
      next.queue.view.subscribe(() => queued.set(next.queue.view.get())),
      next.queue.outside.subscribe(() => outside.set(next.queue.outside.get())),
    ];
  };
  mirror(current);
  const subscription: SubscriptionSource = {
    pauses,
    resume: (key) => current.subscription.resume(key),
    cancel: (key) => current.subscription.cancel(key),
  };
  const leftovers: LeftoverSource = {
    items: leftoverItems,
    settle: (id, action) =>
      current.leftovers?.settle(id, action) ??
      Promise.resolve({ ok: false, reason: "no runtime is connected" }),
  };
  const subagents: SubagentSource = {
    agents,
    stop: (id) => current.subagents.stop(id),
    revive: (id) => current.subagents.revive(id),
    steer: (id, text) => current.subagents.steer(id, text),
    follow: (children, now) => current.subagents.follow(children, now),
  };
  const queue: QueueSource = {
    view: queued,
    outside,
    follow: (rows) => current.queue.follow(rows),
    followNotice: (params) => current.queue.followNotice(params),
    remove: (id) => current.queue.remove(id),
    resume: (id) => current.queue.resume(id),
    continue: (sessionId) => current.queue.continue(sessionId),
    stopAndContinue: () => current.queue.stopAndContinue(),
  };
  const extensionListeners = new Set<() => void>();
  let unsubscribeExtensions = current.extensions.onChanged?.(() => fireAll(extensionListeners));
  const viewListeners = new Set<() => void>();
  const attachListeners = new Set<() => void>();
  const editorListeners = new Set<() => void>();
  /** Runs `call` on the attached editor and tells the listeners when it succeeded: only a save or a switch changes saved values. */
  const changing =
    <A extends unknown[], R extends { readonly ok: boolean }>(
      call: (editor: ProfileEditorSource) => (...args: A) => Promise<R>,
    ) =>
    async (...args: A): Promise<R> => {
      const result = await call(current.admin.editor)(...args);
      if (result.ok) fireAll(editorListeners);
      return result;
    };
  // Each runtime counts its own sessions, so a move to another runtime is a new session too.
  let runtimes = 0;
  let closed = false;
  let quitting = false;
  const say = (text: string): void => {
    if (options.notices !== undefined) postNoticeWhenOpen(options.notices, text);
  };
  /** A runtime that died is replaced (or one a second window started is joined); what was typed stays. */
  const reconnect = async (): Promise<void> => {
    if (closed || quitting || moving) return;
    moving = true;
    const { workspace } = current.status;
    say("[SyPi warning] Lost the connection to the runtime; reconnecting.");
    try {
      const { sessionId } = current;
      void current.close().catch(() => undefined);
      attach(await options.open(workspace, sessionId), sessionId);
      say(
        "[SyPi] Reconnected. A turn that was running may have been cut off; check it before you send it again.",
      );
    } catch (error) {
      say(
        `[SyPi warning] Could not reconnect: ${message(error)}. Nothing is sent and what you typed is kept; restart SyPi.`,
      );
    } finally {
      moving = false;
    }
  };
  let unsubscribeLost = current.onLost?.(() => void reconnect());
  let unsubscribeViews = current.pluginViews?.subscribe(() => fireAll(viewListeners));
  /** `asked` is the session `next` was opened for; another one it serves replaces a lost one. */
  const attach = (next: RuntimeSession, asked?: string): void => {
    unsubscribe?.();
    unsubscribeViews?.();
    unsubscribeFailures?.();
    unsubscribeOpenFile?.();
    unsubscribeOpenUrl?.();
    unsubscribeHandoff?.();
    unsubscribePermission?.();
    unsubscribeExtensions?.();
    unsubscribeLost?.();
    current = next;
    runtimes++;
    mirror(next);
    unsubscribe = next.control.onContextChanged?.(fire);
    unsubscribeFailures = next.control.onPluginFailure?.(fireFailure);
    unsubscribeOpenFile = next.control.onPluginOpenFile?.(fireOpenFile);
    unsubscribeOpenUrl = next.control.onPluginOpenUrl?.(fireOpenUrl);
    unsubscribeHandoff = next.control.onPluginHandoff?.(fireHandoff);
    unsubscribePermission = next.control.onPluginPermission?.(firePermission);
    unsubscribeExtensions = next.extensions.onChanged?.(() => fireAll(extensionListeners));
    unsubscribeViews = next.pluginViews?.subscribe(() => fireAll(viewListeners));
    unsubscribeLost = next.onLost?.(() => void reconnect());
    // The new runtime holds nothing sent to the last, so whoever sent it sends it again.
    fireAll(attachListeners);
    // What the sources list belongs to the new runtime: whoever shows it reads again.
    fire();
    fireAll(extensionListeners);
    fireAll(viewListeners);
    if (options.notices !== undefined) showReplacement(options.notices, asked, next.sessionId);
  };
  void options.pending?.then(
    (real) => (closed ? undefined : attach(real)),
    () => undefined,
  );

  async function changeDirectory(directory: string): Promise<DirectoryResult> {
    if (moving) return { ok: false, reason: "a move is already in progress" };
    moving = true;
    try {
      try {
        await options.admit?.(directory);
      } catch (error) {
        return { ok: false, reason: message(error) };
      }
      const from = current.status.workspace;
      const { sessionId } = current;
      const left = await current.detach();
      if (!left.ok) return left;
      try {
        await options.released();
        attach(await options.open(directory));
        return {
          ok: true,
          workspace: current.status.workspace,
          profile: current.status.profile,
          sessionId: current.sessionId,
        };
      } catch (error) {
        const reason = message(error);
        try {
          await options.released();
          attach(await options.open(from, sessionId), sessionId);
        } catch (restore) {
          return {
            ok: false,
            reason: `${reason}; ${from} could not be reopened either: ${message(restore)}`,
          };
        }
        return { ok: false, reason };
      }
    } finally {
      moving = false;
    }
  }

  const control = new Proxy({} as RuntimeControl, {
    get(_target, key) {
      if (key === "changeDirectory") return changeDirectory;
      if (key === "onContextChanged") {
        return (listener: () => void) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        };
      }
      if (key === "onPluginOpenUrl") {
        return (listener: (url: string) => void) => {
          openUrlListeners.add(listener);
          return () => void openUrlListeners.delete(listener);
        };
      }
      if (key === "onPluginHandoff") {
        return (listener: (note: string) => void) => {
          handoffListeners.add(listener);
          return () => void handoffListeners.delete(listener);
        };
      }
      if (key === "onPluginPermission") {
        return (listener: (answer: PluginPermissionAnswer) => void) => {
          permissionListeners.add(listener);
          return () => void permissionListeners.delete(listener);
        };
      }
      if (key === "onPluginOpenFile") {
        return (listener: (request: PluginOpenFile) => void) => {
          openFileListeners.add(listener);
          return () => void openFileListeners.delete(listener);
        };
      }
      if (key === "onPluginFailure") {
        return (listener: (failure: PluginFailure) => void) => {
          failureListeners.add(listener);
          return () => void failureListeners.delete(listener);
        };
      }
      const value: unknown = Reflect.get(current.control, key);
      return typeof value === "function" ? value.bind(current.control) : value;
    },
  });

  return {
    get status() {
      return current.status;
    },
    get sessionId() {
      return current.sessionId;
    },
    control,
    subscription,
    get resets() {
      return current.resets;
    },
    leftovers,
    subagents,
    queue,
    exit: follow(() => current.exit, {
      // Stopping the runtime on the way out drops the connection: that one is meant.
      quit: async (behavior) => {
        quitting = true;
        try {
          await current.exit.quit(behavior);
        } catch (error) {
          quitting = false;
          throw error;
        }
      },
    }),
    memory: follow(() => current.memory),
    mcp: follow(() => current.mcp),
    extensions: follow(() => current.extensions, {
      onChanged: (listener: () => void) => {
        extensionListeners.add(listener);
        return () => void extensionListeners.delete(listener);
      },
    }),
    pluginSecrets: follow(() => current.pluginSecrets ?? unavailablePluginSecrets()),
    mcpContext: follow(() => current.mcpContext ?? unavailableMcpContext()),
    pluginProfile: follow(
      () =>
        current.pluginProfile ??
        (options.pending !== undefined && runtimes === 0
          ? pendingPluginProfile()
          : unavailablePluginProfile()),
    ),
    pluginViews: follow(() => current.pluginViews ?? noPluginViews, {
      epoch: () => runtimes * 1_000_000 + (current.pluginViews?.epoch() ?? 0),
      subscribe: (listener: () => void) => {
        viewListeners.add(listener);
        return () => void viewListeners.delete(listener);
      },
    }),
    skills: (files) => follow(() => current.skills(files)),
    models: follow(() => current.models),
    admin: {
      editor: follow(() => current.admin.editor, {
        save: changing((editor) => editor.save.bind(editor)),
        activate: changing((editor) => editor.activate.bind(editor)),
        onChanged: (listener: () => void) => {
          editorListeners.add(listener);
          return () => void editorListeners.delete(listener);
        },
      }),
      grants: follow(() => current.admin.grants),
      destinations: follow(() => current.admin.destinations),
      transfer: follow(() => current.admin.transfer),
    },
    setPolicy: (policy) => current.setPolicy(policy),
    onAttach: (listener) => {
      attachListeners.add(listener);
      return () => void attachListeners.delete(listener);
    },
    detach: (): Promise<ControlResult> => current.detach(),
    close: () => {
      closed = true;
      unsubscribeLost?.();
      unsubscribe?.();
      unsubscribeFailures?.();
      unsubscribeOpenFile?.();
      unsubscribeOpenUrl?.();
      unsubscribeHandoff?.();
      unsubscribeExtensions?.();
      unsubscribeViews?.();
      return current.close();
    },
  };
}
