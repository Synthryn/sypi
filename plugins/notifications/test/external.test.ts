import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NotificationConsumer, type Request } from "../host/consumer.ts";
import { notificationPreferences } from "../host/external.ts";
import { PluginEffectLedger } from "../../../packages/runtime/src/plugins/effects.ts";
import { PrivateNetworkDestinations } from "../../../packages/runtime/src/plugins/backends/destinations.ts";
import { NetworkRequestBackend } from "../../../packages/runtime/src/plugins/backends/network.ts";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostObserveParams,
} from "@synthryn/sypi/sdk/host";

it("external adapters require destination consent, report failures, suppress quiet hours and deduplicate", async () => {
  const received: { path: string; headers: Record<string, unknown>; body: string }[] = [];
  let response = 200;
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      received.push({ path: req.url ?? "", headers: req.headers, body });
      res.writeHead(response).end("fixture");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-notify-external-")));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing address");
    mkdirSync(join(root, "workspace"));
    const destinations = new PrivateNetworkDestinations(
      join(root, "state"),
      join(root, "workspace"),
    );
    const configured = ["webhook", "ntfy"].map((id) =>
      destinations.setFromUser({
        id,
        url: `http://notify.test:${address.port}/${id}`,
        method: "POST",
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
        credentialReference: null,
      }),
    );
    const instance: PluginHostInstance = {
      runtimeId: "runtime",
      instanceId: "notifications",
      profileId: "profile",
      configRevision: "config",
      generation: "generation",
      stateNamespace: "notifications",
      package: {
        origin: "local:notifications",
        id: "notifications",
        version: { major: 0, minor: 1, patch: 0 },
        digest: `sha256:${"1".repeat(64)}`,
      },
    };
    const approved = new Set<string>();
    const ledger = new PluginEffectLedger(
      {
        current: (_owner, effect) => ({
          epoch: 0,
          allowed: effect.kind !== "network.request" || approved.has(effect.destinationId),
        }),
      },
      {
        "network.request": new NetworkRequestBackend(
          destinations,
          async () => ({}),
          async () => [{ address: "127.0.0.1", family: 4 }],
        ),
      },
    );
    const occurrenceId = ledger.issue({
      instance,
      permissionMode: "declared",
      requestedCapabilities: ["network.request"],
      permissionCeiling: ["network.request"],
      deadline: performance.now() + 30000,
      purpose: "observation",
      admittedConfig: {},
      operationId: null,
      runId: null,
      registryLease: "lease",
    });
    let preferences: unknown;
    const effects = new Map<string, PluginHostEffectSpec>();
    let serial = 0;
    const request = (async (method: string, params: Record<string, unknown>) => {
      if (method === "host.effect.admit") {
        const effect = params["effect"] as PluginHostEffectSpec;
        if (effect.kind === "network.request")
          return ledger.admit(params as unknown as Parameters<typeof ledger.admit>[0]);
        const actionId = `local-${++serial}`;
        effects.set(actionId, effect);
        return { actionId, actionRevision: "revision", remainingMs: 5000 };
      }
      if (method === "host.effect.execute") {
        const effect = effects.get(params["actionId"] as string);
        if (!effect)
          return ledger.execute(params as unknown as Parameters<typeof ledger.execute>[0]);
        const value =
          effect.kind === "state.read"
            ? { revision: "preferences", value: preferences }
            : { revision: `view-${serial}` };
        return { status: "completed", value };
      }
      throw new Error("unexpected request");
    }) as Request;
    const consumer = new NotificationConsumer(
      instance,
      request,
      { registrationId: "view", revision: "initial" },
      { registrationId: "session-status", revision: "initial" },
      () => Date.UTC(2026, 0, 1, 12),
    );
    const scope = {
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      operationId: "operation",
      profileId: "profile",
      runId: "run",
      generation: "generation",
      configRevision: "config",
    };
    const observe = (
      id: string,
      phase: PluginHostObserveParams["event"]["phase"] = "run.settled",
      outcome: "completed" | "failed" | "pending" = "completed",
      relatedId = id,
      submissionId = id,
    ) =>
      consumer.observe({
        instanceId: instance.instanceId,
        occurrenceId,
        observationId: id,
        subscriptionId: "subscription",
        sequence: String(++serial),
        origin: {
          profileId: "profile",
          configRevision: "config",
          submissionId: phase.startsWith("session.") ? null : submissionId,
        },
        event: {
          phase,
          context: phase.startsWith("session.")
            ? {
                kind: "session",
                runtimeId: scope.runtimeId,
                historyId: scope.historyId,
                sessionId: scope.sessionId,
              }
            : { kind: "operation", scope },
          eventId: id,
          revision: "event-revision",
          outcome,
          relatedId,
          subject: { kind: "none" },
        },
      } as PluginHostObserveParams);
    const select = (index: number, quietHours: unknown = null) => {
      preferences = {
        revision: "policy",
        profileId: "profile",
        triggers: ["run.completed"],
        channels: ["external"],
        priority: "high",
        quietHours,
        externalDestinationId: configured[index]?.id,
        destinations: configured.map((d, i) => ({
          id: d.id,
          revision: d.revision,
          adapter: i ? "ntfy" : "webhook",
        })),
      };
    };
    select(0);
    await observe("denied");
    expect(received).toHaveLength(0);
    expect((await consumer.command(occurrenceId, scope)).status).toContain("not-authorized");
    approved.add("webhook");
    await observe("completed");
    expect(received).toHaveLength(1);
    const first = received[0];
    if (!first) throw new Error("missing webhook delivery");
    expect(JSON.parse(first.body)).toEqual({
      title: "Run completed",
      body: "Open the session to review the result.",
      priority: "high",
      event: "run.completed",
      eventId: "completed",
    });
    await observe("completed");
    expect(received).toHaveLength(1);
    select(1);
    await observe("second-denied");
    expect(received).toHaveLength(1);
    approved.add("ntfy");
    await observe("topic");
    expect(received[1]).toMatchObject({
      path: "/ntfy",
      body: "Open the session to review the result.",
      headers: { title: "Run completed", priority: "4" },
    });
    response = 503;
    await observe("failed");
    expect((await consumer.command(occurrenceId, scope)).status).toContain(
      "External delivery failed",
    );
    await observe("failed");
    expect(received).toHaveLength(3);
    select(0, { timeZone: "UTC", startMinute: 660, endMinute: 780 });
    await observe("quiet");
    expect(received).toHaveLength(3);
    expect((await consumer.command(occurrenceId, scope)).status).not.toContain("Suppressed");
    response = 200;
    select(0);
    preferences = {
      ...(preferences as Record<string, unknown>),
      triggers: ["run.failed", "approval.waiting"],
      priority: "low",
    };
    await observe("run-failure", "run.settled", "failed");
    expect(JSON.parse(received[3]?.body ?? "null")).toMatchObject({
      event: "run.failed",
      priority: "low",
      title: "Run failed",
    });
    await observe("approval", "approval.waiting", "pending");
    expect(JSON.parse(received[4]?.body ?? "null")).toMatchObject({
      event: "approval.waiting",
      priority: "high",
      title: "Approval requested",
    });
    preferences = { ...(preferences as Record<string, unknown>), triggers: ["run.blocked"] };
    await observe("blocked-first", "run.blocked", "pending", "unrelated-blocker", "same-run");
    await observe("blocked-second", "run.blocked", "pending", "unrelated-blocker", "same-run");
    expect(received).toHaveLength(7);
    expect(JSON.parse(received[5]?.body ?? "null").eventId).toBe("blocked-first");
    expect(JSON.parse(received[6]?.body ?? "null").eventId).toBe("blocked-second");
    const phases = [
      "child.finished",
      "child.failed",
      "session.opened",
      "session.closed",
      "session.attached",
      "session.detached",
    ] as const;
    preferences = { ...(preferences as Record<string, unknown>), triggers: phases };
    for (const phase of phases) {
      const before = received.length;
      const outcome = phase === "child.failed" ? "failed" : "completed";
      await observe(
        phase,
        phase,
        outcome,
        phase.startsWith("session.") ? "" : "child-run",
        "parent",
      );
      expect(received).toHaveLength(before + 1);
      expect(JSON.parse(received[before]?.body ?? "null")).toMatchObject({ event: phase });
      await observe(
        phase,
        phase,
        outcome,
        phase.startsWith("session.") ? "" : "child-run",
        "parent",
      );
      expect(received).toHaveLength(before + 1);
      preferences = {
        ...(preferences as Record<string, unknown>),
        quietHours: { timeZone: "UTC", startMinute: 660, endMinute: 780 },
      };
      await observe(`${phase}-quiet`, phase, outcome, "another-child", "parent");
      expect(received).toHaveLength(before + 1);
      preferences = { ...(preferences as Record<string, unknown>), quietHours: null };
      await observe(`${phase}-next`, phase, outcome, "another-child", "parent");
      expect(received).toHaveLength(before + 2);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      }),
    );
    rmSync(root, { recursive: true, force: true });
  }
});

it("preferences refuse plaintext credentials and foreign-profile destinations", () => {
  const base = {
    revision: "policy",
    profileId: "profile",
    triggers: ["run.failed"],
    channels: ["external"],
    priority: "normal",
    quietHours: null,
    externalDestinationId: "team",
    destinations: [{ id: "team", revision: "revision", adapter: "webhook" }],
  };
  expect(notificationPreferences(base, "profile").externalDestinationId).toBe("team");
  expect(() => notificationPreferences(base, "other")).toThrow("this profile");
  expect(() =>
    notificationPreferences(
      { ...base, destinations: [{ ...base.destinations[0], token: "secret" }] },
      "profile",
    ),
  ).toThrow("no URLs or secrets");
});
