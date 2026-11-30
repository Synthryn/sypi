import { expect, it } from "vitest";
import {
  validateNotificationPayload,
  type NotificationIntent,
  type NotificationSource,
} from "../src/protocol.ts";

type Kind = Parameters<typeof validateNotificationPayload>[0];

const accepts = (kind: Kind, input: unknown): boolean => {
  try {
    validateNotificationPayload(kind, input);
    return true;
  } catch {
    return false;
  }
};

const source: NotificationSource = {
  eventId: "e",
  revision: "r",
  identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
  origin: {
    kind: "run",
    execution: { profileId: "p", runId: "r", generation: "g", configRevision: "c" },
    submissionId: "s",
  },
  kind: "approval.waiting",
  relatedId: "approval",
  state: "pending",
};
const intent: NotificationIntent = {
  deliveryId: "d",
  source,
  packageInstanceId: "i",
  packageGeneration: "package-g",
  policyRevision: "p",
  channel: "native",
  destinationRevision: null,
  priority: "normal",
  title: "Approval requested",
  body: "Open the approval view",
};

it("notification payloads accept bounded native intent and reject invented scope", () => {
  expect(validateNotificationPayload("intent", intent)).toEqual(intent);
  expect(accepts("intent", { ...intent, scope: { operationId: "invented" } })).toBe(false);
  expect(accepts("intent", { ...intent, channel: "external" })).toBe(false);
  expect(
    accepts("intent", { ...intent, channel: "external", destinationRevision: "destination-r" }),
  ).toBe(true);
  expect(
    accepts("source", { ...source, kind: "run.completed", state: "completed", relatedId: "s" }),
  ).toBe(true);
  expect(accepts("source", { ...source, kind: "run.completed", state: "completed" })).toBe(false);
  expect(
    accepts("source", {
      ...source,
      origin: { kind: "session", profileId: "p", configRevision: "c" },
    }),
  ).toBe(false);
  const session = {
    ...source,
    origin: { kind: "session", profileId: "p", configRevision: "c" },
    kind: "session.opened",
    relatedId: null,
    state: "completed",
  };
  expect(accepts("source", session)).toBe(true);
  expect(accepts("source", { ...session, relatedId: "invented" })).toBe(false);
  const policy = {
    revision: "r",
    profileId: "p",
    triggers: ["approval.waiting"],
    channels: ["native"],
    priority: "normal",
    quietHours: { timeZone: "America/New_York", startMinute: 1380, endMinute: 420 },
    externalDestinationId: null,
  };
  expect(accepts("policy", policy)).toBe(true);
  expect(accepts("policy", { ...policy, channels: ["external"] })).toBe(false);
  expect(accepts("policy", { ...policy, triggers: ["approval.waiting", "approval.waiting"] })).toBe(
    false,
  );
  expect(
    accepts("policy", { ...policy, quietHours: { ...policy.quietHours, timeZone: "not/a-zone" } }),
  ).toBe(false);
});

it("notification result distinguishes submitted from unknown", () => {
  const submitted = {
    instanceId: "i",
    deliveryId: "d",
    status: "submitted",
    reason: "none",
  } as const;
  expect(validateNotificationPayload("result", submitted)).toEqual(submitted);
  expect(
    validateNotificationPayload("result", { ...submitted, status: "unknown", reason: "transport" })
      .status,
  ).toBe("unknown");
  expect(accepts("result", { ...submitted, status: "displayed" })).toBe(false);
  expect(accepts("result", { ...submitted, reason: "permission-denied" })).toBe(false);
  expect(accepts("result", { ...submitted, status: "failed", reason: "permission-denied" })).toBe(
    true,
  );
  expect(accepts("result", { ...submitted, status: "cancelled", reason: "cancelled" })).toBe(true);
});
