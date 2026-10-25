import {
  validateNotificationPayload,
  type NotificationChannel,
  type NotificationKind,
  type NotificationPolicy,
  type NotificationSource,
} from "../src/protocol.ts";

export type NotificationPolicyProjection = {
  readonly source: NotificationSource;
  readonly policy: NotificationPolicy;
  readonly channels: readonly NotificationChannel[];
  readonly reason: "none" | "profile-mismatch" | "trigger-unselected" | "revoked" | "quiet-hours";
  readonly title: string;
  readonly body: string;
};

const templates: Record<NotificationKind, readonly [string, string]> = {
  "approval.waiting": [
    "Approval requested",
    "Open the approval view to review the pending request.",
  ],
  "run.completed": ["Run completed", "Open the session to review the result."],
  "run.failed": ["Run failed", "Open the session to review the failure."],
  "run.blocked": ["Run blocked", "Open the session to review what is needed."],
  "child.finished": ["Child finished", "Open the parent session to review the child result."],
  "child.failed": ["Child failed", "Open the parent session to review the child failure."],
  "compaction.waiting": ["Compaction requested", "Open Context to review the pending compaction."],
  "session.opened": ["Session opened", "A session was opened."],
  "session.closed": ["Session closed", "A session was closed."],
  "session.attached": ["Session attached", "A client attached to the session."],
  "session.detached": ["Session detached", "A client detached from the session."],
};

// Data projection only: validated identity and caller-supplied revocation are not authority.
export function projectNotificationPolicy(
  sourceInput: NotificationSource,
  policyInput: NotificationPolicy,
  captureTimeMs: number,
  revoked: boolean,
): NotificationPolicyProjection {
  const source = validateNotificationPayload("source", sourceInput);
  const policy = validateNotificationPayload("policy", policyInput);
  if (
    !Number.isSafeInteger(captureTimeMs) ||
    !Number.isFinite(new Date(captureTimeMs).getTime()) ||
    typeof revoked !== "boolean"
  )
    throw new TypeError("invalid notification capture context");
  const profileId =
    source.origin.kind === "run" ? source.origin.execution.profileId : source.origin.profileId;
  let reason: NotificationPolicyProjection["reason"] = "none";
  if (revoked) reason = "revoked";
  else if (profileId !== policy.profileId) reason = "profile-mismatch";
  else if (!policy.triggers.includes(source.kind)) reason = "trigger-unselected";
  else if (
    policy.quietHours !== null &&
    policy.quietHours.startMinute !== policy.quietHours.endMinute
  ) {
    const { timeZone, startMinute, endMinute } = policy.quietHours;
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(captureTimeMs);
    const hour = parts.find((part) => part.type === "hour");
    const minute = parts.find((part) => part.type === "minute");
    if (!hour || !minute) throw new RangeError("unavailable notification local time");
    const localMinute = Number(hour.value) * 60 + Number(minute.value);
    const quiet =
      startMinute < endMinute
        ? localMinute >= startMinute && localMinute < endMinute
        : localMinute >= startMinute || localMinute < endMinute;
    if (quiet) reason = "quiet-hours";
  }
  const [title, body] = templates[source.kind];
  return {
    source,
    policy,
    channels: reason === "none" ? [...policy.channels] : [],
    reason,
    title,
    body,
  };
}
