import { expect, it } from "vitest";
import { projectNotificationPolicy } from "../host/policy.ts";
import { type NotificationPolicy, type NotificationSource } from "../src/protocol.ts";

const source: NotificationSource = {
  eventId: "event",
  revision: "event-revision",
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  origin: {
    kind: "run",
    execution: {
      profileId: "original-profile",
      runId: "run",
      generation: "run-generation",
      configRevision: "original-config",
    },
    submissionId: "submission",
  },
  kind: "approval.waiting",
  relatedId: "approval",
  state: "pending",
};
const policy: NotificationPolicy = {
  revision: "policy-revision",
  profileId: "original-profile",
  triggers: ["approval.waiting"],
  channels: ["terminal", "native"],
  priority: "normal",
  quietHours: null,
  externalDestinationId: null,
};
const time = Date.parse("2026-10-18T12:00:00Z");

it("notification policy preserves original profile and captured configuration after edits", () => {
  const editable = { ...policy, channels: [...policy.channels] };
  const captured = projectNotificationPolicy(source, editable, time, false);
  editable.profileId = "other-profile";
  editable.channels.splice(0);
  editable.revision = "new-policy";
  expect(captured.source.origin).toEqual(source.origin);
  expect(captured.policy.profileId).toBe("original-profile");
  expect(captured.policy.revision).toBe("policy-revision");
  expect(captured.policy.priority).toBe("normal");
  expect(captured.channels).toEqual(["terminal", "native"]);
  expect(captured.reason).toBe("none");
});

it("notification policy selects triggers and channels without accepting foreign profiles or revocation", () => {
  const external = {
    ...policy,
    channels: ["external"] as const,
    externalDestinationId: "destination",
  };
  const permitted = projectNotificationPolicy(source, external, time, false);
  expect(permitted.channels).toEqual(["external"]);
  expect(permitted.policy.externalDestinationId).toBe("destination");
  expect(permitted.reason).toBe("none");
  for (const [input, revoked, reason] of [
    [{ ...policy, triggers: [] }, false, "trigger-unselected"],
    [{ ...policy, profileId: "other-profile" }, false, "profile-mismatch"],
    [policy, true, "revoked"],
  ] as const) {
    const refused = projectNotificationPolicy(source, input, time, revoked);
    expect(refused.reason).toBe(reason);
    expect(refused.channels).toEqual([]);
  }
  const session: NotificationSource = {
    ...source,
    kind: "session.opened",
    state: "completed",
    relatedId: null,
    origin: { kind: "session", profileId: "original-profile", configRevision: "session-config" },
  };
  const projected = projectNotificationPolicy(
    session,
    { ...policy, triggers: ["session.opened"] },
    time,
    false,
  );
  expect(projected.reason).toBe("none");
  expect(projected.source.origin).toEqual(session.origin);
});

it("notification quiet hours wrap midnight and never exempt high priority", () => {
  const quiet: NotificationPolicy = {
    ...policy,
    priority: "high",
    quietHours: { timeZone: "UTC", startMinute: 1380, endMinute: 420 },
  };
  for (const instant of ["2026-10-18T23:00:00Z", "2026-10-19T00:00:00Z", "2026-10-19T06:59:59Z"]) {
    const captured = projectNotificationPolicy(source, quiet, Date.parse(instant), false);
    expect(captured.reason).toBe("quiet-hours");
    expect(captured.channels).toEqual([]);
    expect(captured.policy.priority).toBe("high");
  }
  expect(
    projectNotificationPolicy(source, quiet, Date.parse("2026-10-19T07:00:00Z"), false).channels,
  ).toEqual(["terminal", "native"]);
  expect(
    projectNotificationPolicy(
      source,
      { ...quiet, quietHours: { timeZone: "UTC", startMinute: 0, endMinute: 0 } },
      Date.parse("2026-10-19T00:00:00Z"),
      false,
    ).reason,
  ).toBe("none");
});

it("notification quiet hours use explicit zone and current DST minute without catchup", () => {
  const quiet: NotificationPolicy = {
    ...policy,
    quietHours: { timeZone: "America/New_York", startMinute: 90, endMinute: 120 },
  };
  const before = projectNotificationPolicy(
    source,
    quiet,
    Date.parse("2026-11-01T05:29:00Z"),
    false,
  );
  const first = projectNotificationPolicy(source, quiet, Date.parse("2026-11-01T05:30:00Z"), false);
  const repeated = projectNotificationPolicy(
    source,
    quiet,
    Date.parse("2026-11-01T06:30:00Z"),
    false,
  );
  const after = projectNotificationPolicy(source, quiet, Date.parse("2026-11-01T07:00:00Z"), false);
  expect(before.reason).toBe("none");
  expect(first.reason).toBe("quiet-hours");
  expect(repeated.reason).toBe("quiet-hours");
  expect(after.reason).toBe("none");
  expect(first.channels).toEqual([]);
  const utc = { ...quiet, quietHours: { timeZone: "UTC", startMinute: 90, endMinute: 120 } };
  expect(
    projectNotificationPolicy(source, utc, Date.parse("2026-11-01T05:30:00Z"), false).reason,
  ).toBe("none");
  expect(
    projectNotificationPolicy(source, quiet, Date.parse("2026-03-08T06:59:00Z"), false).reason,
  ).toBe("quiet-hours");
  expect(
    projectNotificationPolicy(source, quiet, Date.parse("2026-03-08T07:00:00Z"), false).reason,
  ).toBe("none");
});

it("notification presentation uses bounded fixed templates and refuses raw content", () => {
  const captured = projectNotificationPolicy(source, policy, time, false);
  expect(captured.title).toBe("Approval requested");
  expect(captured.body).toBe("Open the approval view to review the pending request.");
  expect(Buffer.byteLength(captured.title)).toBeLessThanOrEqual(128);
  expect(Buffer.byteLength(captured.body)).toBeLessThanOrEqual(512);
  const rawSource = { ...source, text: "private tool output" };
  expect(() => projectNotificationPolicy(rawSource, policy, time, false)).toThrow(SyntaxError);
  expect(() =>
    projectNotificationPolicy(
      source,
      { ...policy, quietHours: { timeZone: "not/a-zone", startMinute: 1, endMinute: 2 } },
      time,
      false,
    ),
  ).toThrow(SyntaxError);
  expect(() => projectNotificationPolicy(source, policy, Number.NaN, false)).toThrow(TypeError);
});
