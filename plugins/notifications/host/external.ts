import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";
import { validateNotificationPayload, type NotificationPolicy } from "../src/protocol.ts";

export type NotificationDestination = {
  id: string;
  revision: string;
  adapter: "webhook" | "ntfy";
};
export type NotificationPreferences = NotificationPolicy & {
  destinations?: readonly NotificationDestination[];
};

// URLs and credential bindings belong to the host destination store, never package state.
export function notificationPreferences(
  input: unknown,
  profileId: string,
): NotificationPreferences {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid notification preferences");
  const { destinations = [], ...policyInput } = input as Record<string, unknown>;
  const policy = validateNotificationPayload("policy", policyInput);
  if (policy.profileId !== profileId) throw new Error("Preferences must belong to this profile");
  if (!Array.isArray(destinations) || destinations.length > 16)
    throw new Error("Invalid notification destinations");
  const captured = destinations.map((value: unknown): NotificationDestination => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Invalid notification destination");
    const d = value as Record<string, unknown>;
    if (
      Object.keys(d).length !== 3 ||
      !["adapter", "id", "revision"].every((key) => Object.hasOwn(d, key)) ||
      typeof d["id"] !== "string" ||
      !/^[a-zA-Z0-9._:-]{1,256}$/.test(d["id"]) ||
      typeof d["revision"] !== "string" ||
      !/^[a-zA-Z0-9._:-]{1,256}$/.test(d["revision"]) ||
      (d["adapter"] !== "webhook" && d["adapter"] !== "ntfy")
    )
      throw new Error(
        "Destinations require host id/revision and webhook or ntfy adapter; no URLs or secrets",
      );
    return { id: d["id"], revision: d["revision"], adapter: d["adapter"] };
  });
  if (
    new Set(captured.map((d) => d.id)).size !== captured.length ||
    (policy.externalDestinationId !== null &&
      !captured.some((d) => d.id === policy.externalDestinationId))
  )
    throw new Error("Select a configured external destination");
  return { ...policy, ...(captured.length ? { destinations: captured } : {}) };
}

export function notificationPolicy(preferences: NotificationPreferences): NotificationPolicy {
  const { destinations: _destinations, ...policy } = preferences;
  return policy;
}

export function externalNotification(
  destination: NotificationDestination,
  notice: {
    title: string;
    body: string;
    priority: "low" | "normal" | "high";
    event: string;
    eventId: string;
  },
): Extract<PluginHostEffectSpec, { kind: "network.request" }> {
  return {
    kind: "network.request",
    destinationId: destination.id,
    destinationRevision: destination.revision,
    method: "POST",
    headers:
      destination.adapter === "webhook"
        ? { "Content-Type": "application/json" }
        : {
            "Content-Type": "text/plain; charset=utf-8",
            Title: notice.title,
            Priority: notice.priority === "high" ? "4" : notice.priority === "low" ? "2" : "3",
          },
    body: destination.adapter === "webhook" ? JSON.stringify(notice) : notice.body,
  };
}
