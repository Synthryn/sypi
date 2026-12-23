import { expect, it } from "vitest";
import { createPluginClient } from "../../../packages/client/src/plugin-client.ts";
import { eventually } from "../../helpers/eventually.ts";
import { pluginManagementMethods } from "../../../packages/client/src/plugins.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../packages/protocol/src/rpc-envelope.ts";
import {
  encodePublicNotification,
  encodePublicResult,
} from "../../../packages/protocol/src/public-session-contract.ts";
import type { PrivateLocalConnection } from "../../../packages/client/src/local-connection.ts";
import type { ContributionRecord } from "../../../packages/protocol/src/plugin-contribution-snapshot.ts";

it("plugin client validates command and snapshot responses and subscribes before reading", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const replacement = {
    snapshot: {
      identity,
      cursor: { streamId: "stream", sequence: "0" },
      registryRevision: "registry",
      configRevision: "config",
      records: [] as ContributionRecord[],
      deliveries: [],
    },
    viewBindings: [],
  };
  const context = {
    protocol: { major: 1, minor: 1 },
    features: ["plugin.commands.v1", "plugin.contributions.v1"],
    contributionMode: portableContributionMode,
  };
  const listeners = new Set<(frame: Uint8Array) => void>();
  const calls: string[] = [];
  let invalid = false;
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request required");
      calls.push(call.method);
      if (invalid)
        return encodeRpcResponse(call.id, {
          result: {
            status: "admitted",
            operationId: "operation",
            invocationId: "invoke",
            injected: true,
          },
        });
      if (call.method === "client.command.invoke")
        return encodePublicResult(
          call.method,
          String(call.id),
          { status: "admitted", operationId: "operation", invocationId: "invoke" },
          undefined,
          context,
        );
      if (call.method === "client.session.subscribe")
        return encodePublicResult(call.method, String(call.id), {
          subscriptionId: "subscription",
          identity,
          cursor: "0",
        });
      if (call.method === "client.session.unsubscribe")
        return encodePublicResult(call.method, String(call.id), { status: "unsubscribed" });
      if (call.method === "client.view.action")
        return encodePublicResult(call.method, String(call.id), {
          status: "accepted",
          viewRevision: "view-revision",
        });
      const later = (call.params as { page?: number }).page !== undefined;
      return encodePublicResult(
        "client.contributions.snapshot",
        String(call.id),
        later
          ? { snapshot: { ...replacement.snapshot, records: [], deliveries: [] }, viewBindings: [] }
          : replacement,
        undefined,
        context,
      );
    },
    onFrame(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {},
  };
  const client = createPluginClient(connection, portableContributionMode);
  const received: unknown[] = [];
  const errors: unknown[] = [];
  const unsubscribe = await client.subscribeContributions(
    { attachmentId: "attachment", identity, afterCursor: "0" },
    (value) => received.push(value),
    (error) => errors.push(error),
  );
  // The registry is read page by page; an empty page ends the read.
  expect(calls).toEqual([
    "client.session.subscribe",
    "client.contributions.snapshot",
    "client.contributions.snapshot",
  ]);
  const changed = encodePublicNotification(
    {
      jsonrpc: "2.0",
      method: "runtime.contributions.changed",
      params: { subscriptionId: "subscription", ...replacement },
    },
    undefined,
    context,
  );
  for (const listener of listeners) listener(changed);
  expect(received).toHaveLength(2);
  expect(errors).toEqual([]);
  expect(await client.listPluginCommands("attachment")).toEqual([]);
  const record: ContributionRecord = {
    key: {
      origin: "fixture",
      packageId: "plugin",
      contributionId: "command",
      generation: "generation",
    },
    package: {
      origin: "fixture",
      id: "plugin",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
    registrationId: "command",
    revision: "revision",
    state: "eligible",
    descriptor: {
      kind: "command",
      contributionId: "command",
      name: "status",
      description: "Status",
      placement: { surface: "command-palette", position: 0 },
      handler: { id: "status", inputContract: "json-v1", outputContract: "json-v1" },
    },
  };
  replacement.snapshot.records.push(record);
  expect(await client.listPluginCommands("attachment")).toEqual([record]);
  expect(
    await client.pluginViewAction({
      attachmentId: "attachment",
      target: { identity, operationId: "operation" },
      execution: {
        profileId: "profile",
        configRevision: "config",
        generation: "generation",
        runId: "run",
      },
      scope: {
        pluginId: "plugin",
        pluginGeneration: "generation",
        viewId: "view",
        viewRevision: "view-revision",
      },
      nodeId: "save",
      actionId: "action",
      actionNonce: "nonce",
      value: { kind: "press" },
    }),
  ).toEqual({ status: "accepted", viewRevision: "view-revision" });
  const command = {
    attachmentId: "attachment",
    command: { registrationId: "command", expectedRevision: "revision" },
    profileId: "profile",
    expectedConfigRevision: "config",
    submissionId: "submission",
    arguments: {},
  };
  expect(await client.invokePluginCommand(command)).toEqual({
    status: "admitted",
    operationId: "operation",
    invocationId: "invoke",
  });
  invalid = true;
  await expect(client.invokePluginCommand(command)).rejects.toThrow(
    "invalid public session contract",
  );
  await expect(client.invokePluginCommand({ ...command, attachmentId: "" })).rejects.toThrow(
    "invalid public session contract",
  );
  invalid = false;
  await unsubscribe();
  expect(listeners.size).toBe(0);
  expect(calls.at(-1)).toBe("client.session.unsubscribe");
});

it("plugin management refuses malformed state and removal receipts", async () => {
  let result: unknown = { generation: "generation", packages: [] };
  const calls: unknown[] = [];
  const client = pluginManagementMethods(async (method, params) => {
    calls.push({ method, params });
    return result;
  });
  expect(await client.listPlugins()).toEqual(result);
  expect(await client.settlePluginUpdate("origin", "plugin", "cancel")).toEqual(result);
  expect(calls.at(-1)).toEqual({
    method: "client.plugins.update.settle",
    params: { origin: "origin", packageId: "plugin", mode: "cancel" },
  });
  expect(await client.restartPlugin("origin", "plugin")).toEqual(result);
  expect(calls.at(-1)).toEqual({
    method: "client.plugins.restart",
    params: { origin: "origin", packageId: "plugin" },
  });
  const packages = [
    { origin: "o", packageId: "plugin", memoryBytes: 1024, cpuPermille: 5 },
    { origin: "o", packageId: "thread", memoryBytes: 2048, memoryScope: "js" },
    { origin: "o", packageId: "relay", memoryBytes: 2048, holds: ["relay listening"] },
  ];
  result = { packages };
  expect(await client.pluginResources?.()).toEqual(packages);
  result = { packages: [{ origin: "o", packageId: "plugin", memoryBytes: -1 }] };
  await expect(client.pluginResources?.()).rejects.toThrow("invalid plugin resources");
  result = { packages: [{ origin: "o", packageId: "plugin", memoryBytes: 1, memoryScope: "rss" }] };
  await expect(client.pluginResources?.()).rejects.toThrow("invalid plugin resources");
  result = { packages: [{ origin: "o", packageId: "relay", memoryBytes: 1, holds: [7] }] };
  await expect(client.pluginResources?.()).rejects.toThrow("invalid plugin resources");
  result = { packages: [{ origin: "o", packageId: "relay", memoryBytes: 1, holds: "x" }] };
  await expect(client.pluginResources?.()).rejects.toThrow("invalid plugin resources");
  result = { generation: "generation", packages: [], hidden: true };
  await expect(client.listPlugins()).rejects.toThrow("invalid installed");
  result = { status: "removal-incomplete", remaining: ["pending effect"] };
  expect(await client.removePlugin("origin", "plugin", "drain", false)).toEqual(result);
  expect(calls.at(-1)).toEqual({
    method: "client.plugins.remove",
    params: {
      origin: "origin",
      packageId: "plugin",
      mode: "drain",
      uninstall: false,
      purge: false,
    },
  });
  result = { status: "removed", remaining: ["pending effect"] };
  await expect(client.removePlugin("origin", "plugin", "cancel", true)).rejects.toThrow(
    "invalid plugin removal",
  );
  const before = calls.length;
  await expect(client.approvePlugin("")).rejects.toThrow("invalid plugin identifier");
  await expect(client.settlePluginUpdate("origin", "plugin", "stop" as "cancel")).rejects.toThrow(
    "invalid update mode",
  );
  await expect(client.reviewPlugin("plugin.tgz", "bad")).rejects.toThrow("invalid plugin artifact");
  expect(calls).toHaveLength(before);
});

it("plugin client advertises renderer support on every attachment snapshot", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const requests: unknown[] = [];
  const replacement = {
    snapshot: {
      identity,
      cursor: { streamId: "stream", sequence: "0" },
      registryRevision: "registry",
      configRevision: "config",
      records: [],
      deliveries: [],
    },
    viewBindings: [],
  };
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("request required");
      requests.push(request.params);
      return encodePublicResult(
        "client.contributions.snapshot",
        String(request.id),
        replacement,
        undefined,
        {
          protocol: { major: 1, minor: 1 },
          features: ["plugin.contributions.v1"],
          contributionMode: portableContributionMode,
        },
      );
    },
    onFrame: () => () => {},
    async close() {},
  };
  const rich = createPluginClient(connection, portableContributionMode, ["table"]);
  const portable = createPluginClient(connection, portableContributionMode);
  expect(await rich.contributionSnapshot("rich-attachment")).toEqual(replacement);
  expect(await portable.contributionSnapshot("portable-attachment")).toEqual(replacement);
  await rich.listPluginCommands("rich-attachment");
  expect(requests).toEqual([
    { attachmentId: "rich-attachment", richKinds: ["table"] },
    { attachmentId: "rich-attachment", richKinds: ["table"], page: 1 },
    { attachmentId: "portable-attachment", richKinds: [] },
    { attachmentId: "portable-attachment", richKinds: [], page: 1 },
    { attachmentId: "rich-attachment", richKinds: ["table"] },
    { attachmentId: "rich-attachment", richKinds: ["table"], page: 1 },
  ]);
});

it("plugin client reports the runtime's refusal as itself, not as a contract failure", async () => {
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request required");
      return encodeRpcResponse(call.id, {
        error: { code: -32008, message: "configuration changed" },
      });
    },
    onFrame: () => () => {},
    async close() {},
  };
  const client = createPluginClient(connection, portableContributionMode);
  await expect(
    client.invokePluginCommand({
      attachmentId: "attachment",
      command: { registrationId: "command", expectedRevision: "revision" },
      profileId: "profile",
      expectedConfigRevision: "stale",
      submissionId: "submission",
      arguments: {},
    }),
  ).rejects.toThrow("configuration changed");
});

it("plugin client acts on a repair that arrives before the subscribe reply is read", async () => {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const replacement = {
    snapshot: {
      identity,
      cursor: { streamId: "stream", sequence: "0" },
      registryRevision: "registry",
      configRevision: "config",
      records: [],
      deliveries: [],
    },
    viewBindings: [],
  };
  const context = {
    protocol: { major: 1, minor: 1 },
    features: ["plugin.contributions.v1"],
    contributionMode: portableContributionMode,
  };
  const listeners = new Set<(frame: Uint8Array) => void>();
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request required");
      if (call.method === "client.session.subscribe") {
        // The registry moved right after the runtime subscribed us: its repair overtakes the reply.
        const repair = encodePublicNotification({
          jsonrpc: "2.0",
          method: "runtime.session.repair",
          params: { subscriptionId: "subscription", identity, reason: "item-too-large" },
        });
        for (const listener of listeners) listener(repair);
        return encodePublicResult(call.method, String(call.id), {
          subscriptionId: "subscription",
          identity,
          cursor: "0",
        });
      }
      return encodePublicResult(
        "client.contributions.snapshot",
        String(call.id),
        replacement,
        undefined,
        context,
      );
    },
    onFrame(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {},
  };
  const client = createPluginClient(connection, portableContributionMode);
  const errors: unknown[] = [];
  await client.subscribeContributions(
    { attachmentId: "attachment", identity, afterCursor: "0" },
    () => {},
    (error) => errors.push(error),
  );
  expect(errors).toEqual([new Error("contribution subscription requires repair")]);
});

it("plugin management refuses a destination whose optional field has the wrong type", async () => {
  const destination = {
    id: "d1",
    revision: "r1",
    url: "https://example.test/hook",
    method: "POST",
    allowPrivateAddresses: false,
    loopbackDevelopment: false,
    credentialReference: null,
  };
  let result: unknown = { destinations: [{ ...destination, maxFileBytes: 1024, ca: "pem" }] };
  const client = pluginManagementMethods(async () => result);
  expect(await client.listNetworkDestinations?.()).toEqual([
    { ...destination, maxFileBytes: 1024, ca: "pem" },
  ]);
  result = { destinations: [{ ...destination, maxFileBytes: "big" }] };
  await expect(client.listNetworkDestinations?.()).rejects.toThrow("invalid destination response");
});

/** A subscribed client whose first-page reads wait until the test answers each, with a revision or a failure. */
function slowReads() {
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const at = (registryRevision: string) => ({
    snapshot: {
      identity,
      cursor: { streamId: "stream", sequence: "0" },
      registryRevision,
      configRevision: "config",
      records: [],
      deliveries: [],
    },
    viewBindings: [],
  });
  const context = {
    protocol: { major: 1, minor: 1 },
    features: ["plugin.contributions.v1"],
    contributionMode: portableContributionMode,
  };
  const listeners = new Set<(frame: Uint8Array) => void>();
  const notify = (method: "runtime.contributions.changed" | "runtime.contributions.stale") => {
    const frame = encodePublicNotification(
      method === "runtime.contributions.stale"
        ? { jsonrpc: "2.0", method, params: { subscriptionId: "subscription" } }
        : { jsonrpc: "2.0", method, params: { subscriptionId: "subscription", ...at("changed") } },
      undefined,
      context,
    );
    for (const listener of listeners) listener(frame);
  };
  const reads: ((answer: string | Error) => void)[] = [];
  const connection: PrivateLocalConnection = {
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request required");
      if (call.method === "client.session.subscribe")
        return encodePublicResult(call.method, String(call.id), {
          subscriptionId: "subscription",
          identity,
          cursor: "0",
        });
      if (call.method === "client.session.unsubscribe")
        return encodePublicResult(call.method, String(call.id), { status: "unsubscribed" });
      const later = (call.params as { page?: number }).page !== undefined;
      const answer = later ? "any" : await new Promise<string | Error>((done) => reads.push(done));
      if (answer instanceof Error) throw answer;
      return encodePublicResult(
        "client.contributions.snapshot",
        String(call.id),
        at(answer),
        undefined,
        context,
      );
    },
    onFrame(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async close() {},
  };
  const client = createPluginClient(connection, portableContributionMode);
  const shown: string[] = [];
  const errors: unknown[] = [];
  const subscribe = () =>
    client.subscribeContributions(
      { attachmentId: "attachment", identity, afterCursor: "0" },
      (replacement) => shown.push(replacement.snapshot.registryRevision),
      (error) => errors.push(error),
    );
  return { notify, reads, shown, errors, subscribe };
}

// A re-read is slower than a notification: one that lands after a later change would put back the
// registry that change replaced.
it("plugin client keeps a later change over a slower read, for the first read and a stale one", async () => {
  const { notify, reads, shown, errors, subscribe } = slowReads();
  const subscribed = subscribe();
  await eventually(() => expect(reads).toHaveLength(1));
  notify("runtime.contributions.changed");
  reads[0]?.("first read");
  await subscribed;
  expect(shown).toEqual(["changed"]);

  notify("runtime.contributions.stale");
  await eventually(() => expect(reads).toHaveLength(2));
  notify("runtime.contributions.changed");
  reads[1]?.("stale read");
  notify("runtime.contributions.stale");
  await eventually(() => expect(reads).toHaveLength(3));
  reads[2]?.("second stale read");
  await eventually(() => expect(shown).toHaveLength(3));
  expect(shown).toEqual(["changed", "changed", "second stale read"]);
  expect(errors).toEqual([]);
});

// While plugins install the registry moves under every read; a read that a later notice overtook is
// not a broken subscription, but a read nothing overtook still is.
it("plugin client reports a failed read only when no later change overtook it", async () => {
  const { notify, reads, shown, errors, subscribe } = slowReads();
  const subscribed = subscribe();
  await eventually(() => expect(reads).toHaveLength(1));
  notify("runtime.contributions.stale");
  await eventually(() => expect(reads).toHaveLength(2));
  reads[0]?.(new Error("first read moved"));
  await subscribed;
  notify("runtime.contributions.stale");
  await eventually(() => expect(reads).toHaveLength(3));
  reads[1]?.(new Error("stale read moved"));
  reads[2]?.(new Error("last read failed"));
  await eventually(() => expect(errors).toHaveLength(1));
  expect(errors).toEqual([new Error("last read failed")]);
  expect(shown).toEqual([]);

  const fresh = slowReads();
  const refused = fresh.subscribe();
  await eventually(() => expect(fresh.reads).toHaveLength(1));
  fresh.reads[0]?.(new Error("first read failed"));
  await expect(refused).rejects.toThrow("first read failed");
});
