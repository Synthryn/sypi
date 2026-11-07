import { expect, it } from "vitest";
import {
  NotificationDeliveryModel,
  type NotificationSubscription,
} from "../host/delivery-model.ts";
import { validateNotificationPayload, type NotificationIntent } from "../src/protocol.ts";

const subscription = (
  profileId = "profile",
  packageGeneration = "package-generation",
): NotificationSubscription => ({
  subscriptionId: `${profileId}:${packageGeneration}`,
  profileId,
  packageGeneration,
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
  packageInstanceId: `${profileId}:instance`,
});
function intent(index: number, binding = subscription()): NotificationIntent {
  return validateNotificationPayload("intent", {
    deliveryId: `delivery-${index}`,
    source: {
      eventId: `event-${index}`,
      revision: "revision",
      identity: binding.identity,
      origin: {
        kind: "run",
        execution: {
          profileId: binding.profileId,
          runId: "run",
          generation: "run-generation",
          configRevision: "config",
        },
        submissionId: "submission",
      },
      kind: "approval.waiting",
      relatedId: "approval",
      state: "pending",
    },
    packageInstanceId: binding.packageInstanceId,
    packageGeneration: binding.packageGeneration,
    policyRevision: "policy",
    channel: "native",
    destinationRevision: null,
    priority: "normal",
    title: "Approval waiting",
    body: "SyPi needs your decision",
  });
}
const accept = (
  model: NotificationDeliveryModel,
  index: number,
  binding = subscription(),
  now = 0,
) => model.admit(binding.subscriptionId, index + 1, intent(index, binding), now);
const submitted = (value: NotificationIntent) =>
  ({
    instanceId: value.packageInstanceId,
    deliveryId: value.deliveryId,
    status: "submitted",
    reason: "none",
  }) as const;

it("notification model admits bounded work and refuses entry and retained byte overflow", () => {
  const binding = subscription();
  const model = new NotificationDeliveryModel([binding]);
  for (let i = 0; i < 16; i++) expect(accept(model, i).outcome).toBe("accepted");
  expect(accept(model, 16)).toEqual({ outcome: "refused", reason: "overflow" });
  expect(model.takeOverflowIndicator()).toBe(true);
  expect(model.takeOverflowIndicator()).toBe(false);
  expect(model.begin("delivery-0", 1, true)).not.toBeNull();
  expect(model.complete(binding.packageGeneration, submitted(intent(0)), 2)).toBe("recorded");
  expect(accept(model, 17, binding, 2).outcome).toBe("accepted");

  const bytes = new NotificationDeliveryModel([binding]);
  const outcomes: ReturnType<typeof bytes.admit>[] = [];
  let admitted = 0;
  for (let i = 0; i < 128; i++) {
    const value = intent(i);
    const large = { ...value, title: "t".repeat(128), body: "b".repeat(512) };
    const result = bytes.admit(binding.subscriptionId, i + 1, large, i);
    outcomes.push(result);
    if (result.outcome === "refused") break;
    admitted++;
    bytes.cancel(value.deliveryId, "cancelled");
  }
  expect(outcomes).toEqual([
    ...Array.from({ length: admitted }, (_, index) => ({
      outcome: "accepted",
      status: {
        deliveryId: `delivery-${index}`,
        sourceEventId: `event-${index}`,
        channel: "native",
        status: "queued",
        reason: "none",
      },
    })),
    { outcome: "refused", reason: "overflow" },
  ]);
  expect(admitted).toBeGreaterThan(16);
  expect(admitted).toBeLessThan(128);
  expect(bytes.status("delivery-0")?.status).toBe("cancelled");
});

it("notification model keeps exact duplicates and refuses mismatches retained ID collisions and stale cutoffs", () => {
  const model = new NotificationDeliveryModel([subscription()]);
  expect(accept(model, 0).outcome).toBe("accepted");
  expect(accept(model, 0).outcome).toBe("duplicate");
  expect(
    model.admit(subscription().subscriptionId, 1, { ...intent(0), body: "changed" }, 0),
  ).toEqual({ outcome: "refused", reason: "invalid" });
  expect(
    model.admit(subscription().subscriptionId, 2, { ...intent(1), deliveryId: "delivery-0" }, 0),
  ).toEqual({ outcome: "refused", reason: "invalid" });
  model.cancel("delivery-0", "cancelled");
  expect(model.evictCompleted()).toBe(0);
  model.noReplayBefore(subscription().subscriptionId, 2);
  expect(model.evictCompleted()).toBe(1);
  expect(accept(model, 0)).toEqual({ outcome: "refused", reason: "stale" });
  expect(accept(model, 1).outcome).toBe("accepted");
});

it("notification model bounds aggregate admission without evicting another profile", () => {
  const bindings = Array.from({ length: 5 }, (_, index) => subscription(`profile-${index}`));
  const model = new NotificationDeliveryModel(bindings);
  // test-lint-allow vacuous-universal: bindings is Array.from({ length: 5 }).
  for (const [profile, binding] of bindings.entries()) {
    if (profile === 4) break;
    for (let i = 0; i < 16; i++)
      expect(accept(model, profile * 16 + i, binding).outcome).toBe("accepted");
  }
  const fifth = bindings[4];
  if (!fifth) throw new Error("missing profile fixture");
  expect(accept(model, 64, fifth)).toEqual({ outcome: "refused", reason: "overflow" });
  expect(model.status("delivery-0")?.status).toBe("queued");
  model.cancel("delivery-0", "cancelled");
  expect(accept(model, 65, fifth).outcome).toBe("accepted");
});

it("notification model replenishes beyond lifetime admission count under supplied no replay facts", () => {
  const binding = subscription();
  const model = new NotificationDeliveryModel([binding]);
  // Synthetic truthful producer facts exercise replenishment, not producer authentication.
  for (let index = 0; index < 1100; index++) {
    const value = intent(index);
    expect(accept(model, index).outcome).toBe("accepted");
    expect(accept(model, index).outcome).toBe("duplicate");
    model.cancel(value.deliveryId, "cancelled");
    model.noReplayBefore(binding.subscriptionId, index + 2);
    expect(model.evictCompleted()).toBe(1);
    expect(model.status(value.deliveryId)).toBeNull();
    expect(accept(model, index)).toEqual({ outcome: "refused", reason: "stale" });
  }
  expect(accept(model, 1100).outcome).toBe("accepted");
  expect(model.takeOverflowIndicator()).toBe(false);
});

it("notification model protects queued active and unknown entries across supplied cutoff eviction", () => {
  const binding = subscription();
  const model = new NotificationDeliveryModel([binding]);
  for (let index = 0; index < 4; index++) accept(model, index);
  model.begin("delivery-0", 0, true);
  model.noReplayBefore(binding.subscriptionId, 5);
  expect(model.evictCompleted()).toBe(0);
  model.cancel("delivery-1", "cancelled");
  expect(model.evictCompleted()).toBe(1);
  expect(
    model.complete(
      binding.packageGeneration,
      {
        instanceId: binding.packageInstanceId,
        deliveryId: "delivery-0",
        status: "unknown",
        reason: "transport",
      },
      0,
    ),
  ).toBe("recorded");
  expect(model.evictCompleted()).toBe(0);
  expect(model.status("delivery-0")?.status).toBe("unknown");
  expect(model.status("delivery-2")?.status).toBe("queued");
  expect(model.begin("delivery-2", 0, true)).not.toBeNull();
  model.endSubscription(binding.subscriptionId, "disabled");
  expect(model.evictCompleted()).toBe(1);
  expect(model.status("delivery-0")?.status).toBe("unknown");
  expect(model.status("delivery-2")?.status).toBe("unknown");
});

it("notification model preserves original profile and separate package and run generations", () => {
  const original = subscription();
  const other = subscription("other", "replacement");
  const model = new NotificationDeliveryModel([original, other]);
  expect(accept(model, 0, original).outcome).toBe("accepted");
  expect(model.admit(other.subscriptionId, 2, intent(1, original), 0)).toEqual({
    outcome: "refused",
    reason: "invalid",
  });
  model.stopRun(original.profileId, "run", original.packageGeneration);
  expect(model.status("delivery-0")?.status).toBe("queued");
  expect(model.begin("delivery-0", 1, true)?.intent.source.origin).toEqual(intent(0).source.origin);
  expect(model.complete(other.packageGeneration, submitted(intent(0)), 2)).toBe("stale");
  expect(model.complete(original.packageGeneration, submitted(intent(0)), 2)).toBe("recorded");
});

it("notification model serializes instance submissions and distinguishes expiry before and after start", () => {
  const model = new NotificationDeliveryModel([subscription()]);
  accept(model, 0);
  accept(model, 1);
  expect(model.begin("delivery-0", 1, false)).toBeNull();
  expect(model.begin("delivery-0", 2, true)?.remainingMs).toBe(4998);
  expect(model.begin("delivery-1", 3, true)).toBeNull();
  expect(model.begin("delivery-1", 5000, true)).toBeNull();
  expect(model.status("delivery-1")).toMatchObject({ status: "cancelled", reason: "deadline" });
  expect(model.status("delivery-0")).toMatchObject({ status: "unknown", reason: "deadline" });
  expect(model.complete(subscription().packageGeneration, submitted(intent(0)), 5001)).toBe(
    "stale",
  );
  expect(model.status("delivery-0")?.status).toBe("unknown");
  const clamped = new NotificationDeliveryModel([subscription()]);
  clamped.admit(subscription().subscriptionId, 1, intent(0), 10, 20);
  expect(clamped.begin("delivery-0", 30, true)).toBeNull();
  expect(() => clamped.begin("delivery-0", 29, true)).toThrow("monotonic");
});

it("notification model cancels pending notices but preserves captured terminal and uncertain submissions", () => {
  const model = new NotificationDeliveryModel([subscription()]);
  accept(model, 0);
  accept(model, 1);
  const value = intent(2);
  const terminal = validateNotificationPayload("intent", {
    ...value,
    source: { ...value.source, kind: "run.completed", relatedId: "submission", state: "completed" },
  });
  model.admit(subscription().subscriptionId, 3, terminal, 0);
  model.begin("delivery-0", 1, true);
  model.stopRun("profile", "run", "run-generation");
  expect(model.status("delivery-0")?.status).toBe("unknown");
  expect(model.status("delivery-1")?.status).toBe("cancelled");
  expect(model.status("delivery-2")?.status).toBe("queued");
  expect(accept(model, 0, subscription(), 1).outcome).toBe("duplicate");
  const approval = new NotificationDeliveryModel([subscription()]);
  accept(approval, 0);
  approval.resolveApproval("other", "approval");
  expect(approval.status("delivery-0")?.status).toBe("queued");
  approval.resolveApproval("profile", "approval");
  expect(approval.status("delivery-0")?.status).toBe("cancelled");
});

it("notification model fences disabled late completion without recalling submitted effects", () => {
  const model = new NotificationDeliveryModel([subscription()]);
  accept(model, 0);
  accept(model, 1);
  accept(model, 2);
  model.begin("delivery-0", 1, true);
  model.complete(subscription().packageGeneration, submitted(intent(0)), 2);
  model.begin("delivery-1", 3, true);
  model.endSubscription(subscription().subscriptionId, "disabled");
  expect(model.status("delivery-0")?.status).toBe("submitted");
  expect(model.status("delivery-1")?.status).toBe("unknown");
  expect(model.status("delivery-2")?.status).toBe("cancelled");
  expect(model.complete(subscription().packageGeneration, submitted(intent(1)), 4)).toBe("stale");
  expect(model.complete(subscription().packageGeneration, submitted(intent(1)), 4)).toBe("stale");
  expect(accept(model, 3, subscription(), 4)).toEqual({ outcome: "refused", reason: "disabled" });
  expect(model.evictCompleted()).toBe(2);
  expect(model.status("delivery-1")?.status).toBe("unknown");
});

it("notification attachment detach preserves shared delivery and cancellation reply is not absence proof", () => {
  const model = new NotificationDeliveryModel([subscription()]);
  accept(model, 0);
  accept(model, 1);
  model.detachAttachment();
  expect(model.begin("delivery-0", 1, true)).not.toBeNull();
  model.detachAttachment();
  expect(
    model.complete(
      subscription().packageGeneration,
      {
        instanceId: subscription().packageInstanceId,
        deliveryId: "delivery-0",
        status: "cancelled",
        reason: "cancelled",
      },
      2,
    ),
  ).toBe("recorded");
  expect(model.status("delivery-0")?.status).toBe("unknown");
  expect(model.begin("delivery-1", 3, true)).not.toBeNull();
});
