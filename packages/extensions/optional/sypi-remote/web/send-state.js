export function failureForMessage(message) {
  if (message.errorMessage) {
    return {
      detail: message.errorMessage,
      action: /authentication|credential|api\s*key|unauthori[sz]ed|\b401\b/iu.test(
        message.errorMessage,
      )
        ? "Check the configured provider in SyPi, then retry this turn."
        : "Retry this turn when the provider is ready.",
    };
  }
  if (message.stopReason === "aborted") {
    return { detail: "The turn was stopped before it completed.", action: "Retry this turn." };
  }
  if (message.stopReason === "error") {
    return {
      detail: "The provider could not complete this turn.",
      action: "Retry this turn when the provider is ready.",
    };
  }
  return undefined;
}

function equivalentTerminalFailure(left, right) {
  if (left?.role !== "assistant" || right?.role !== "assistant") return false;
  if (left?.text !== right?.text) return false;
  const leftFailure = failureForMessage(left);
  const rightFailure = failureForMessage(right);
  return (
    leftFailure !== undefined &&
    rightFailure !== undefined &&
    leftFailure.action === rightFailure.action
  );
}

export function overlayEventMessages(rows, eventMessages, toRow) {
  const indexes = new Map(rows.map((message, index) => [message.messageKey, index]));
  const claimedEquivalentRows = new Set();
  for (const [messageKey, message] of eventMessages) {
    const next = toRow(messageKey, message);
    const index = indexes.get(messageKey);
    if (index === undefined) {
      const equivalentIndex = rows.findIndex(
        (row, rowIndex) =>
          !claimedEquivalentRows.has(rowIndex) && equivalentTerminalFailure(row, next),
      );
      if (equivalentIndex !== -1) {
        claimedEquivalentRows.add(equivalentIndex);
        continue;
      }
      indexes.set(messageKey, rows.length);
      rows.push(next);
    } else {
      const previous = rows[index];
      rows[index] = next;
      if (equivalentTerminalFailure(previous, next)) claimedEquivalentRows.add(index);
    }
  }
  return rows;
}

function serializedContent(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/**
 * Assistant messages do not carry a session-entry id. Match a terminal SSE
 * message to a later snapshot entry only when that entry was created after
 * the send baseline, so an older identical reply cannot hide a live reply.
 */
export function matchesPersistedStreamMessage(streamMessage, entry, baselineIds) {
  if (!streamMessage || !entry || entry.type !== "message" || !entry.message) return false;
  const entryKey = String(entry.id ?? entry.message.id ?? "");
  if (entryKey !== "" && baselineIds?.has(entryKey)) return false;
  const persisted = entry.message;
  if (equivalentTerminalFailure({ ...persisted, text: "" }, { ...streamMessage, text: "" }))
    return true;
  return (
    persisted.role === streamMessage.role &&
    persisted.stopReason === streamMessage.stopReason &&
    persisted.errorMessage === streamMessage.errorMessage &&
    serializedContent(persisted.content) === serializedContent(streamMessage.content)
  );
}

function cloneAttachments(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (attachment) =>
        attachment &&
        typeof attachment === "object" &&
        typeof attachment.name === "string" &&
        typeof attachment.mediaType === "string" &&
        typeof attachment.data === "string",
    )
    .map(({ name, mediaType, data }) => ({ name, mediaType, data }));
}

export function consumeFailedSendDraft(send) {
  if (!send || send.status !== "failed" || send.draftRestored === true) return undefined;
  send.draftRestored = true;
  return {
    content: typeof send.content === "string" ? send.content : "",
    attachments: cloneAttachments(send.attachments),
  };
}

export function clearAcceptedSendAttachments(send, session, controller) {
  if (send.status === "failed") return false;
  controller?.clear?.();
  session.attachments = [];
  return true;
}

export function terminalFailureEventKey(eventMessages, sendStates, message, fallbackKey) {
  if (failureForMessage(message) === undefined) return fallbackKey;
  const sends = [...sendStates.values()];
  const hasPendingSend = sends.some(
    (send) =>
      !["completed", "failed", "cancelled", "stopped", "aborted", "done"].includes(send.status),
  );
  if (hasPendingSend) return fallbackKey;
  const failed = sends.filter(
    (send) => send.status === "failed" && typeof send.assistantMessageKey === "string",
  );
  const associated = failed.filter((send) => eventMessages.has(send.assistantMessageKey)).length;
  const eventFailures = [...eventMessages.values()].filter(
    (eventMessage) => failureForMessage(eventMessage) !== undefined,
  ).length;
  if (failed.length > 0 && associated === failed.length && eventFailures >= failed.length)
    return failed.at(-1).assistantMessageKey;
  return fallbackKey;
}

export function reconcileSendStates(sendStates, remote) {
  const sends = [...sendStates.values()].toSorted((left, right) => left.sequence - right.sequence);
  const claimedAssistantKeys = new Set();
  for (const send of sends) {
    if (typeof send.assistantMessageKey === "string")
      claimedAssistantKeys.add(send.assistantMessageKey);
  }
  const claimedTransientKeys = new Set();
  const claimedUserKeys = new Set();
  for (const send of sends) {
    if (send.status === "failed" || send.status === "completed") continue;
    const user = remote.find(
      (message) =>
        message.role === "user" &&
        !send.baselineIds.has(message.messageKey) &&
        !claimedUserKeys.has(message.messageKey) &&
        message.text === send.content,
    );
    if (user) {
      claimedUserKeys.add(user.messageKey);
      send.remoteMessageKey = user.messageKey;
      if (send.status === "sending" || send.status === "sent" || send.status === "queued") {
        send.status = "running";
      }
    }
    const transientAssistant = remote.find(
      (message) =>
        message.role === "assistant" &&
        message.transient === true &&
        !claimedTransientKeys.has(message.messageKey),
    );
    if (transientAssistant && !send.assistantMessageKey) {
      claimedTransientKeys.add(transientAssistant.messageKey);
      send.status = "running";
    }
    const assistant = remote.find(
      (message) =>
        message.role === "assistant" &&
        message.transient !== true &&
        !send.baselineIds.has(message.messageKey) &&
        !claimedAssistantKeys.has(message.messageKey),
    );
    if (!assistant) continue;
    claimedAssistantKeys.add(assistant.messageKey);
    send.assistantMessageKey = assistant.messageKey;
    const wasSettled = send.status === "failed" || send.status === "completed";
    const failure = failureForMessage(assistant);
    if (failure) {
      send.status = "failed";
      send.errorMessage = failure.detail;
    } else {
      send.status = "completed";
    }
    if (!wasSettled) send.unread = true;
  }
  const settled = [...sendStates.values()]
    .filter((send) => send.status === "failed" || send.status === "completed")
    .toSorted((left, right) => left.sequence - right.sequence);
  for (const send of settled.slice(0, Math.max(0, settled.length - 32))) {
    sendStates.delete(send.localMessageKey);
  }
}
