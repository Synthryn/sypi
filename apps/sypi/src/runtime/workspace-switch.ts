import { type ControlResult, type PluginOpenFile, type RuntimeControl } from "./control.ts";
import type { DirectoryResult } from "./directory-result.ts";
import type { ClientStore } from "../state/client-store.ts";
import { postNoticeWhenOpen } from "./pending.ts";
import type { RuntimeSession } from "./connect.ts";
import type { ProfileEditorSource } from "./profile-editor.ts";
import type { PluginFailure, PluginPermissionAnswer } from "./plugin-outcomes.ts";
import { createStore } from "../state/create-store.ts";
import { follow, listeners } from "./follow.ts";
import { reconnecting, type RetryClock } from "./reconnecting.ts";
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

const fireAll = (all: ReadonlySet<() => void>): void => {
  for (const listener of all) listener();
};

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
  readonly open: (
    workspace: string,
    sessionId?: string,
    /** Set by a window that comes back after a loss: gives the try up. */
    signal?: AbortSignal,
  ) => Promise<RuntimeSession>;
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
  /** What the tries to come back go by; the system's clock when absent. */
  readonly clock?: RetryClock;
}): RuntimeSession {
  let current = options.initial;
  let moving = false;
  const { fire, on: onContextChanged } = listeners();
  const openUrl = listeners<[string]>();
  const handoff = listeners<[string]>();
  const openFile = listeners<[PluginOpenFile]>();
  const permission = listeners<[PluginPermissionAnswer]>();
  const pluginFailure = listeners<[PluginFailure]>();
  let unsubscribe = current.control.onContextChanged?.(fire);
  let unsubscribeFailures = current.control.onPluginFailure?.(pluginFailure.fire);
  let unsubscribeOpenFile = current.control.onPluginOpenFile?.(openFile.fire);
  let unsubscribeOpenUrl = current.control.onPluginOpenUrl?.(openUrl.fire);
  let unsubscribeHandoff = current.control.onPluginHandoff?.(handoff.fire);
  let unsubscribePermission = current.control.onPluginPermission?.(permission.fire);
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
  /** The connection is gone and nothing has replaced it: the window tries to come back by itself. */
  let down = false;
  const series = reconnecting({
    clock: options.clock,
    say: (text) => {
      if (options.notices !== undefined) postNoticeWhenOpen(options.notices, text);
    },
    show: (reconnect) => options.notices?.set((state) => ({ ...state, reconnect })),
    async open(signal) {
      const { sessionId } = current;
      const { workspace } = current.status;
      try {
        await options.admit?.(workspace);
        signal.throwIfAborted();
        const next = await options.open(workspace, sessionId, signal);
        if (signal.aborted) await next.close();
        signal.throwIfAborted();
        attach(next, sessionId); // which says at once when `next` is lost already
        if (down) throw new Error("the connection was lost again");
      } catch (error) {
        // A try that got far enough had the screen show a connection.
        if (down) options.notices?.setLost(true);
        throw error;
      }
    },
  });
  /** A runtime that died is replaced (or one a second window started is joined); what was typed stays. */
  const lost = (): void => {
    down = true;
    // Whoever moves or quits asks again when that fails.
    if (closed || quitting || moving) return;
    void current.close().catch(() => undefined);
    options.notices?.setLost(true);
    series.begin();
  };
  let unsubscribeLost = current.onLost?.(lost);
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
    down = false;
    // An older try that ended late may have shown the loss since this one connected.
    options.notices?.setLost(false);
    runtimes++;
    mirror(next);
    unsubscribe = next.control.onContextChanged?.(fire);
    unsubscribeFailures = next.control.onPluginFailure?.(pluginFailure.fire);
    unsubscribeOpenFile = next.control.onPluginOpenFile?.(openFile.fire);
    unsubscribeOpenUrl = next.control.onPluginOpenUrl?.(openUrl.fire);
    unsubscribeHandoff = next.control.onPluginHandoff?.(handoff.fire);
    unsubscribePermission = next.control.onPluginPermission?.(permission.fire);
    unsubscribeExtensions = next.extensions.onChanged?.(() => fireAll(extensionListeners));
    unsubscribeViews = next.pluginViews?.subscribe(() => fireAll(viewListeners));
    unsubscribeLost = next.onLost?.(lost);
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
    if (down)
      return { ok: false, reason: "the runtime is not connected; move once SyPi has reconnected" };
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
          down = true;
          return {
            ok: false,
            reason: `${reason}; ${from} could not be reopened either: ${message(restore)}`,
          };
        }
        return { ok: false, reason };
      }
    } finally {
      moving = false;
      if (down) lost();
    }
  }

  const control = follow<RuntimeControl>(() => current.control, {
    changeDirectory,
    onContextChanged,
    onPluginOpenUrl: openUrl.on,
    onPluginHandoff: handoff.on,
    onPluginPermission: permission.on,
    onPluginOpenFile: openFile.on,
    onPluginFailure: pluginFailure.on,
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
          if (!down) {
            quitting = false;
            throw error;
          }
          // Nobody is left to ask, so the person leaves. A window that stays, having given up
          // waiting for this answer, comes back.
          setImmediate(() => {
            quitting = false;
            lost();
          });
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
    reconnecting: series,
    close: async () => {
      closed = true;
      unsubscribeLost?.();
      unsubscribe?.();
      unsubscribeFailures?.();
      unsubscribeOpenFile?.();
      unsubscribeOpenUrl?.();
      unsubscribeHandoff?.();
      unsubscribeExtensions?.();
      unsubscribeViews?.();
      await Promise.all([series.stop(), current.close()]);
    },
  };
}
