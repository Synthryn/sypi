function object(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
function statusFrom(value) {
  const row = object(value);
  const candidates = [
    row?.statusCode,
    row?.status,
    row?.$metadata?.httpStatusCode,
    row?.$response?.statusCode,
  ];
  return candidates.find(
    (candidate) =>
      typeof candidate === "number" &&
      Number.isSafeInteger(candidate) &&
      candidate >= 100 &&
      candidate <= 599,
  );
}
function statusFromText(value) {
  if (typeof value !== "string") return undefined;
  const match = /\b([1-5]\d{2})\b/u.exec(value);
  if (match === null) return undefined;
  const status = Number(match[1]);
  return Number.isSafeInteger(status) ? status : undefined;
}
function failureReason(source, thrown) {
  const stopReason = source?.stopReason;
  const errorMessage = source?.errorMessage;
  const thrownMessage = thrown instanceof Error ? thrown.message : undefined;
  const message = typeof errorMessage === "string" ? errorMessage : thrownMessage;
  const status = statusFrom(thrown) ?? statusFromText(message);
  if (stopReason === "aborted" || /\b(?:abort|aborted|cancel(?:led|ed))\b/iu.test(message ?? "")) {
    return { reason: "aborted", retryable: true, ...(status === undefined ? {} : { status }) };
  }
  if (
    status === 401 ||
    /\b(?:authentication|credential|unauthori[sz]ed|api\s*key)\b/iu.test(message ?? "")
  ) {
    return {
      reason: "authentication_required",
      retryable: false,
      ...(status === undefined ? {} : { status }),
    };
  }
  const retryable =
    status === undefined ||
    status === 408 ||
    status === 409 ||
    status === 425 ||
    status === 429 ||
    status >= 500 ||
    /\b(?:connect(?:ion)?|eai_again|enotfound|network|overload|rate.?limit|timeout|timed.?out|upstream)\b/iu.test(
      message ?? "",
    );
  return { reason: "provider_failure", retryable, ...(status === undefined ? {} : { status }) };
}
export function classifyMessageFailure(source, thrown) {
  const classified = failureReason(source, thrown);
  const message =
    classified.reason === "authentication_required"
      ? "authentication required; re-authenticate the configured provider"
      : classified.reason === "aborted"
        ? "request aborted; retry when ready"
        : "provider request failed; retry when ready";
  return { ...classified, message };
}
export function isMessageFailure(value) {
  const row = object(value);
  return row?.["stopReason"] === "error" || row?.["stopReason"] === "aborted";
}
export function normalizeMessageEndEvent(event, now = Date.now()) {
  const row = object(event);
  const message = object(row?.["message"]);
  if (!isMessageFailure(message)) return event;
  const summary = classifyMessageFailure(message);
  return {
    ...row,
    message: {
      ...message,
      errorMessage: summary.message,
      diagnostics: [
        {
          type: "remote_message_failure",
          timestamp: now,
          details: {
            reason: summary.reason,
            retryable: summary.retryable,
            ...(summary.status === undefined ? {} : { status: summary.status }),
          },
        },
      ],
    },
  };
}
export function failureMessageEndEvent(thrown, now = Date.now(), sessionId) {
  const summary = classifyMessageFailure(undefined, thrown);
  return {
    type: "message_end",
    ...(sessionId === undefined ? {} : { sessionId }),
    message: {
      role: "assistant",
      content: [],
      stopReason: summary.reason === "aborted" ? "aborted" : "error",
      errorMessage: summary.message,
      diagnostics: [
        {
          type: "remote_message_failure",
          timestamp: now,
          details: {
            reason: summary.reason,
            retryable: summary.retryable,
            ...(summary.status === undefined ? {} : { status: summary.status }),
          },
        },
      ],
    },
  };
}
