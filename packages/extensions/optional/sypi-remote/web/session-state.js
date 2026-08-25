export const MAX_SESSION_STATES = 12;

const SETTLED_SEND_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "stopped",
  "aborted",
  "done",
]);

export function createSessionState(id) {
  return {
    id,
    lastUsed: 0,
    composerDraft: "",
    attachments: [],
    pendingRequests: 0,
    sendStates: new Map(),
    sendSequence: 0,
    eventMessages: new Map(),
    streamMessage: undefined,
    streamMessageKey: undefined,
    streamMessageEnded: false,
    messageRenderCache: new Map(),
    remoteMessageRows: undefined,
    remoteMessageRowsSource: undefined,
    messageProjection: undefined,
    messageProjectionSource: undefined,
    messageProjectionRevision: 0,
    messageProjectionCacheRevision: -1,
    transcriptSignature: "",
    loadedEntries: [],
    entryWindowStart: 0,
    entryWindowTotal: 0,
    detachedEntryWindow: undefined,
    transcriptWindowStart: undefined,
    transcriptFollowBottom: true,
    transcriptRestore: undefined,
    entriesLoading: false,
    liveActivity: new Map(),
    transcriptMetrics: new Map(),
  };
}

export function sessionHasPendingWork(session) {
  if (session.composerDraft.trim() !== "" || session.attachments.length > 0) return true;
  if (session.streamMessage !== undefined && session.streamMessageEnded !== true) return true;
  if (
    [...session.liveActivity.values()].some(
      (activity) => activity.status === "running" || activity.status === "streaming",
    )
  )
    return true;
  return [...session.sendStates.values()].some((send) => !SETTLED_SEND_STATUSES.has(send.status));
}

export function sessionIndicator(session) {
  const sends = [...session.sendStates.values()];
  const running =
    (session.streamMessage !== undefined && session.streamMessageEnded !== true) ||
    [...session.liveActivity.values()].some(
      (activity) => activity.status === "running" || activity.status === "streaming",
    ) ||
    sends.some((send) => !SETTLED_SEND_STATUSES.has(send.status));
  const error =
    sends.some((send) => send.status === "failed") ||
    [...session.eventMessages.values()].some(
      (message) => typeof message?.errorMessage === "string" || message?.stopReason === "error",
    );
  const unread = sends.filter((send) => send.unread === true).length;
  return { unread, running, error };
}

export function markSessionRead(session) {
  for (const send of session.sendStates.values()) {
    if (SETTLED_SEND_STATUSES.has(send.status)) send.unread = false;
  }
}

export function createSessionStateStore(limit = MAX_SESSION_STATES, onEvict) {
  const states = new Map();
  let clock = 0;
  let activeId;

  function touch(session) {
    clock += 1;
    session.lastUsed = clock;
  }

  function prune() {
    while (states.size > limit) {
      const candidates = [...states.values()]
        .filter((session) => session.id !== activeId)
        .toSorted((left, right) => left.lastUsed - right.lastUsed);
      const idle = candidates.find((session) => !sessionHasPendingWork(session));
      const evicted = idle ?? candidates[0];
      if (evicted === undefined || sessionHasPendingWork(evicted)) break;
      states.delete(evicted.id);
      onEvict?.(evicted);
    }
  }

  function get(id, allowActiveEviction = false) {
    const normalized = typeof id === "string" && id !== "" ? id : "__pending__";
    let session = states.get(normalized);
    if (session === undefined) {
      const candidates = [...states.values()].filter(
        (candidate) => allowActiveEviction || candidate.id !== activeId,
      );
      if (
        states.size >= limit &&
        !candidates.some((candidate) => !sessionHasPendingWork(candidate))
      )
        return undefined;
      session = createSessionState(normalized);
      states.set(normalized, session);
    }
    touch(session);
    if (!allowActiveEviction) prune();
    return session;
  }

  function activate(id) {
    const session = get(id, true);
    if (session === undefined) return undefined;
    markSessionRead(session);
    activeId = session.id;
    touch(session);
    prune();
    return session;
  }

  return {
    get,
    activate,
    activeId: () => activeId,
    peek: (id) => states.get(id),
    has: (id) => states.has(id),
    size: () => states.size,
    values: () => [...states.values()],
  };
}

function normalizedControllerId(id) {
  return typeof id === "string" && id !== "" ? id : "__pending__";
}

export function createSessionControllerStore(createController) {
  const controllers = new Map();
  let activeId;
  let activeController;
  let activeTarget;

  function activate(id, target) {
    const normalized = normalizedControllerId(id);
    if (activeId !== normalized) {
      activeController?.unmount();
      activeController = undefined;
      activeTarget = undefined;
      activeId = normalized;
    }
    let controller = controllers.get(normalized);
    if (controller === undefined) {
      controller = createController(normalized);
      if (controller === undefined) return undefined;
      controllers.set(normalized, controller);
    }
    if (target !== undefined && (activeController !== controller || activeTarget !== target)) {
      controller.mount(target);
      activeController = controller;
      activeTarget = target;
    }
    return controller;
  }

  function evict(id) {
    const normalized = normalizedControllerId(id);
    const controller = controllers.get(normalized);
    if (controller === undefined) return undefined;
    controllers.delete(normalized);
    if (activeController === controller) {
      controller.destroy();
      activeController = undefined;
      activeTarget = undefined;
    } else controller.destroy();
    return controller;
  }

  return {
    activate,
    evict,
    get: (id) => controllers.get(normalizedControllerId(id)),
    activeId: () => activeId,
    values: () => [...controllers.values()],
  };
}
