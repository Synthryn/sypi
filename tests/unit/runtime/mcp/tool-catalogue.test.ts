import { expect, it } from "vitest";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { type CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import {
  CurrentMcpCatalogue,
  type CurrentMcpCatalogueEntry,
  type CurrentMcpCatalogueScope,
} from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class FramedTransport implements CurrentMcpTransport {
  readonly sent: RpcEnvelope[] = [];
  readonly #incoming: Uint8Array[] = [];
  readonly #receivers: Deferred<Uint8Array>[] = [];
  readonly #sentWaiters: {
    readonly predicate: (message: RpcEnvelope) => boolean;
    readonly waiter: Deferred<RpcEnvelope>;
  }[] = [];
  #closed = false;
  #closeCount = 0;
  onSend: (message: RpcEnvelope) => void = () => {};

  get closeCount(): number {
    return this.#closeCount;
  }

  send(frame: Uint8Array): Promise<void> {
    if (this.#closed) return Promise.reject(new Error("transport is closed"));
    const message = parseRpcEnvelope(frame);
    this.sent.push(message);
    for (let index = this.#sentWaiters.length - 1; index >= 0; index--) {
      const entry = this.#sentWaiters[index];
      if (entry?.predicate(message)) {
        this.#sentWaiters.splice(index, 1);
        entry.waiter.resolve(message);
      }
    }
    this.onSend(message);
    return Promise.resolve();
  }

  receive(): Promise<Uint8Array> {
    const frame = this.#incoming.shift();
    if (frame) return Promise.resolve(frame);
    if (this.#closed) return Promise.reject(new Error("transport is closed"));
    const waiter = deferred<Uint8Array>();
    this.#receivers.push(waiter);
    return waiter.promise;
  }

  close(): void {
    this.#closeCount++;
    this.#closed = true;
    for (const receiver of this.#receivers.splice(0))
      receiver.reject(new Error("transport closed"));
  }

  push(frame: Uint8Array): void {
    const receiver = this.#receivers.shift();
    if (receiver) receiver.resolve(frame);
    else this.#incoming.push(frame);
  }

  waitForSent(predicate: (message: RpcEnvelope) => boolean, from = 0): Promise<RpcEnvelope> {
    const existing = this.sent.slice(from).find(predicate);
    if (existing) return Promise.resolve(existing);
    const waiter = deferred<RpcEnvelope>();
    this.#sentWaiters.push({ predicate, waiter });
    return waiter.promise;
  }
}

function tool(name: string, extension: string): ControlValue {
  return {
    name,
    title: `${name} title`,
    description: `${name} description`,
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    extension: { label: extension },
  };
}

function configureServer(transport: FramedTransport, toolsCapability = true): void {
  transport.onSend = (message) => {
    if (message.kind !== "request" || message.method !== "initialize") return;
    transport.push(
      encodeRpcResponse(message.id, {
        result: {
          protocolVersion: "2025-11-25",
          serverInfo: { name: "untrusted-peer", version: "untrusted-version" },
          capabilities: toolsCapability ? { tools: { listChanged: true } } : {},
        },
      }),
    );
  };
}

function configureToolServer(transport: FramedTransport, name: string): void {
  transport.onSend = (message) => {
    if (message.kind !== "request") return;
    if (message.method === "initialize") {
      transport.push(
        encodeRpcResponse(message.id, {
          result: {
            protocolVersion: "2025-11-25",
            serverInfo: { name: "untrusted-peer", version: "untrusted-version" },
            capabilities: { tools: { listChanged: true } },
          },
        }),
      );
    } else if (message.method === "tools/list") {
      transport.push(
        encodeRpcResponse(message.id, { result: { tools: [tool(name, "new-source")] } }),
      );
    }
  };
}

function scope(
  identity: {
    readonly source: unknown;
    readonly context: unknown;
    readonly account: unknown;
    readonly generation: string;
  },
  transport: FramedTransport,
  enabled = true,
): CurrentMcpCatalogueScope {
  return {
    ...identity,
    version: "trusted-version",
    enabled,
    signal: new AbortController().signal,
    isCurrentAuthority: () => true,
    createTransport: () => transport,
  };
}

function requested(method: string) {
  return (message: RpcEnvelope): message is Extract<RpcEnvelope, { readonly kind: "request" }> =>
    message.kind === "request" && message.method === method;
}

it("current MCP tool catalogue fences disabled and changed sources", async () => {
  let disabledFactoryCalls = 0;
  const catalogueEvents: (readonly CurrentMcpCatalogueEntry<"tools">[] | undefined)[] = [];
  const invalidated = deferred<void>();
  let invalidatedAgain: Deferred<void> | undefined;
  const catalogue = new CurrentMcpCatalogue("tools", {
    onChange: (tools) => {
      catalogueEvents.push(tools);
      if (tools === undefined) {
        invalidated.resolve();
        invalidatedAgain?.resolve();
      }
    },
  });
  const disabled = scope(
    { source: "blocked-source", context: "context-a", account: "account-a", generation: "0" },
    new FramedTransport(),
    false,
  );
  await expect(
    catalogue.enable({
      ...disabled,
      createTransport: (signal) => {
        disabledFactoryCalls++;
        return disabled.createTransport(signal);
      },
    }),
  ).rejects.toThrow("disabled or not authorized");
  expect(disabledFactoryCalls).toBe(0);

  const creation = deferred<CurrentMcpTransport>();
  const createdAfterDisable = new FramedTransport();
  const delayedCatalogue = new CurrentMcpCatalogue("tools");
  let factorySignal: AbortSignal | undefined;
  const delayedEnable = delayedCatalogue.enable({
    ...scope(
      { source: "late-source", context: "context-a", account: "account-a", generation: "late" },
      createdAfterDisable,
    ),
    createTransport: (signal) => {
      factorySignal = signal;
      return creation.promise;
    },
  });
  expect(delayedCatalogue.disable()).toBeUndefined();
  expect(factorySignal?.aborted).toBe(true);
  creation.resolve(createdAfterDisable);
  await expect(delayedEnable).rejects.toThrow("disabled or not current");
  expect(createdAfterDisable.closeCount).toBe(1);

  const missingCapabilityTransport = new FramedTransport();
  configureServer(missingCapabilityTransport, false);
  const missingCapability = new CurrentMcpCatalogue("tools");
  await expect(
    missingCapability.enable(
      scope(
        {
          source: "unsupported-source",
          context: "context-a",
          account: "account-a",
          generation: "0",
        },
        missingCapabilityTransport,
      ),
    ),
  ).rejects.toThrow("did not advertise tools capability");
  expect(
    missingCapabilityTransport.sent.some(
      (message) => message.kind === "request" && message.method === "tools/list",
    ),
  ).toBe(false);
  expect(missingCapabilityTransport.closeCount).toBe(1);

  const sourceA = { id: "source-a" };
  const contextA = { id: "context-a" };
  const accountA = { id: "account-a" };
  const transportA = new FramedTransport();
  configureServer(transportA);
  const firstListWait = transportA.waitForSent(requested("tools/list"), transportA.sent.length);
  const enablingA = catalogue.enable(
    scope(
      { source: sourceA, context: contextA, account: accountA, generation: "generation-a" },
      transportA,
    ),
  );
  const firstList = await firstListWait;
  if (firstList.kind !== "request") throw new Error("tools/list request missing");

  const pingResponseWait = transportA.waitForSent(
    (message) => message.kind === "response" && message.id === "server-ping",
  );
  const deniedCallWait = transportA.waitForSent(
    (message) => message.kind === "response" && message.id === "server-call",
  );
  transportA.push(encodeRpcRequest("ping", "server-ping"));
  transportA.push(encodeRpcRequest("tools/call", "server-call", { name: "must-not-run" }));
  expect(await pingResponseWait).toMatchObject({ kind: "response", id: "server-ping", result: {} });
  expect(await deniedCallWait).toMatchObject({
    kind: "response",
    id: "server-call",
    error: { code: -32601 },
  });
  transportA.push(
    encodeRpcNotification("notifications/message", { level: "info", data: "discarded" }),
  );
  transportA.push(encodeRpcNotification("notifications/tools/list_changed"));
  await invalidated.promise;
  expect(catalogue.entries).toBeUndefined();
  expect(
    transportA.sent.filter(
      (message) => message.kind === "request" && message.method === "tools/list",
    ),
  ).toHaveLength(1);

  transportA.push(
    encodeRpcResponse(firstList.id, { result: { tools: [tool("stale", "first-page")] } }),
  );
  await expect(enablingA).rejects.toThrow("tool list changed during refresh");
  expect(catalogue.entries).toBeUndefined();

  const secondListWait = transportA.waitForSent(requested("tools/list"), transportA.sent.length);
  const refreshingA = catalogue.refresh();
  const secondList = await secondListWait;
  if (secondList.kind !== "request") throw new Error("explicit tools/list request missing");
  const thirdListWait = transportA.waitForSent(requested("tools/list"), transportA.sent.length);
  transportA.push(
    encodeRpcResponse(secondList.id, {
      result: { tools: [tool("safe-search", "kept")], nextCursor: "opaque-cursor" },
    }),
  );
  const thirdList = await thirdListWait;
  if (thirdList.kind !== "request") throw new Error("paginated tools/list request missing");
  expect(thirdList.params).toEqual({ cursor: "opaque-cursor" });
  transportA.push(
    encodeRpcResponse(thirdList.id, { result: { tools: [tool("archive", "second-page")] } }),
  );
  const refreshedA = await refreshingA;
  expect(refreshedA).toHaveLength(2);
  expect(refreshedA[0]?.provenance).toMatchObject({
    source: sourceA,
    context: contextA,
    account: accountA,
    version: "trusted-version",
    generation: "generation-a",
    name: "safe-search",
  });
  expect(refreshedA[0]?.provenance.source).toBe(sourceA);
  expect(refreshedA[0]?.descriptor["extension"]).toEqual({ label: "kept" });
  expect(catalogue.entries?.map(({ provenance }) => provenance.name)).toEqual([
    "safe-search",
    "archive",
  ]);

  const sourceOther = { id: "independent-source" };
  const independentTransport = new FramedTransport();
  configureServer(independentTransport);
  independentTransport.onSend = (message) => {
    if (message.kind === "request" && message.method === "initialize") {
      independentTransport.push(
        encodeRpcResponse(message.id, {
          result: {
            protocolVersion: "2025-11-25",
            serverInfo: { name: "independent", version: "1" },
            capabilities: { tools: {} },
          },
        }),
      );
    } else if (message.kind === "request" && message.method === "tools/list") {
      independentTransport.push(
        encodeRpcResponse(message.id, { result: { tools: [tool("other", "other")] } }),
      );
    }
  };
  const independent = new CurrentMcpCatalogue("tools");
  const independentTools = await independent.enable(
    scope(
      { source: sourceOther, context: "other-context", account: "other-account", generation: "1" },
      independentTransport,
    ),
  );

  invalidatedAgain = deferred<void>();
  const lateListWait = transportA.waitForSent(requested("tools/list"), transportA.sent.length);
  const lateRefresh = catalogue.refresh();
  const lateRefreshOutcome = lateRefresh.then(
    () => undefined,
    (error: unknown) => error,
  );
  const lateList = await lateListWait;
  if (lateList.kind !== "request") throw new Error("held tools/list request missing");
  transportA.push(encodeRpcNotification("notifications/tools/list_changed"));
  await invalidatedAgain.promise;
  expect(catalogue.entries).toBeUndefined();
  expect(
    transportA.sent.filter(
      (message) => message.kind === "request" && message.method === "tools/list",
    ),
  ).toHaveLength(4);
  const queuedRefresh = catalogue.refresh();
  const queuedRefreshOutcome = queuedRefresh.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

  const sourceB = { id: "source-b" };
  const transportB = new FramedTransport();
  transportB.onSend = (message) => {
    if (message.kind === "request" && message.method === "tools/list") {
      transportB.push(
        encodeRpcResponse(message.id, { result: { tools: [tool("replacement", "new-source")] } }),
      );
    }
  };
  let authorityB = true;
  const initializeWait = transportB.waitForSent(requested("initialize"));
  const replacementListWait = transportB.waitForSent(requested("tools/list"));
  const enablingB = catalogue.enable({
    ...scope(
      { source: sourceB, context: "context-b", account: "account-b", generation: "generation-b" },
      transportB,
    ),
    isCurrentAuthority: () => authorityB,
  });
  const firstBRequest = await Promise.race([
    initializeWait.then((message) => ({ kind: "initialize" as const, message })),
    replacementListWait.then((message) => ({ kind: "tools/list" as const, message })),
  ]);
  const queuedDecision = await Promise.race([
    queuedRefreshOutcome.then((result) => ({ kind: "settled" as const, result })),
    replacementListWait.then(() => ({ kind: "tools/list" as const })),
  ]);
  const prematureRefreshOutcome = catalogue.refresh().then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  const prematureDecision = await Promise.race([
    prematureRefreshOutcome.then((result) => ({ kind: "settled" as const, result })),
    replacementListWait.then(() => ({ kind: "tools/list" as const })),
  ]);
  const discoveredBeforeNegotiation = transportB.sent.some(
    (message) => message.kind === "request" && message.method === "tools/list",
  );
  const initializeRequest = await initializeWait;
  if (initializeRequest.kind !== "request") throw new Error("initialize request missing");
  transportB.push(
    encodeRpcResponse(initializeRequest.id, {
      result: {
        protocolVersion: "2025-11-25",
        serverInfo: { name: "untrusted-peer", version: "wrong" },
        capabilities: { tools: { listChanged: true } },
      },
    }),
  );
  const enablingBOutcome = await enablingB.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  expect(firstBRequest.kind).toBe("initialize");
  expect(queuedDecision.kind).toBe("settled");
  const queuedResult = queuedDecision.kind === "settled" ? queuedDecision.result : undefined;
  expect(queuedResult).toHaveProperty("error");
  expect(prematureDecision.kind).toBe("settled");
  const prematureResult =
    prematureDecision.kind === "settled" ? prematureDecision.result : undefined;
  expect(prematureResult).toHaveProperty("error");
  expect(discoveredBeforeNegotiation).toBe(false);
  expect(enablingBOutcome).toHaveProperty("value");
  if ("error" in enablingBOutcome) throw enablingBOutcome.error;
  const replaced = enablingBOutcome.value;
  const lateRefreshError = await lateRefreshOutcome;
  expect(lateRefreshError).toBeInstanceOf(Error);
  expect(lateRefreshError).toMatchObject({ message: "MCP catalogue disabled" });
  transportA.push(
    encodeRpcResponse(lateList.id, { result: { tools: [tool("late-stale", "old-source")] } }),
  );
  expect(replaced.map(({ provenance }) => provenance.name)).toEqual(["replacement"]);
  expect(replaced[0]?.provenance.source).toBe(sourceB);
  expect(independent.entries).toBe(independentTools);
  expect(independent.entries?.map(({ provenance }) => provenance.name)).toEqual(["other"]);
  expect(transportA.closeCount).toBe(1);

  authorityB = false;
  expect(catalogue.entries).toBeUndefined();
  expect(transportB.closeCount).toBe(1);
  expect(catalogue.disable()).toBeUndefined();
  expect(catalogue.entries).toBeUndefined();
  const transportC = new FramedTransport();
  configureToolServer(transportC, "replacement");
  const reenabled = await catalogue.enable(
    scope(
      { source: sourceB, context: "context-b", account: "account-b", generation: "generation-c" },
      transportC,
    ),
  );
  expect(reenabled.map(({ provenance }) => provenance.name)).toEqual(["replacement"]);
  expect(catalogueEvents.at(-1)?.map(({ provenance }) => provenance.name)).toEqual(["replacement"]);
  expect(catalogue.entries).toHaveLength(1);
  expect(catalogue.disable()).toBeUndefined();

  const boundaryTransport = new FramedTransport();
  configureServer(boundaryTransport);
  const boundaryCatalogue = new CurrentMcpCatalogue("tools");
  const boundaryListWait = boundaryTransport.waitForSent(requested("tools/list"));
  const boundaryEnable = boundaryCatalogue.enable(
    scope(
      { source: "boundary-source", context: "context", account: "account", generation: "1" },
      boundaryTransport,
    ),
  );
  const boundaryList = await boundaryListWait;
  if (boundaryList.kind !== "request") throw new Error("boundary tools/list request missing");
  const responseBase = encodeRpcResponse(boundaryList.id, {
    result: { tools: [], nextCursor: "" },
  });
  const requestBase = encodeRpcRequest("tools/list", boundaryList.id, { cursor: "" });
  expect(requestBase.byteLength).toBeGreaterThan(responseBase.byteLength);
  const cursor = "x".repeat(MAX_CONTROL_FRAME_BYTES - responseBase.byteLength);
  const nearLimitResponse = encodeRpcResponse(boundaryList.id, {
    result: { tools: [], nextCursor: cursor },
  });
  expect(nearLimitResponse.byteLength).toBe(MAX_CONTROL_FRAME_BYTES);
  expect(() => encodeRpcRequest("tools/list", boundaryList.id, { cursor })).toThrow(
    "invalid JSON-RPC envelope",
  );
  boundaryTransport.push(nearLimitResponse);
  await expect(boundaryEnable).rejects.toThrow("invalid JSON-RPC envelope");
  expect(boundaryTransport.closeCount).toBe(1);

  const floodTransport = new FramedTransport();
  configureServer(floodTransport);
  const floodCatalogue = new CurrentMcpCatalogue("tools");
  const floodListWait = floodTransport.waitForSent(requested("tools/list"));
  const floodEnable = floodCatalogue.enable(
    scope(
      { source: "flood-source", context: "context", account: "account", generation: "1" },
      floodTransport,
    ),
  );
  await floodListWait;
  let eventLoopYielded = false;
  setImmediate(() => {
    eventLoopYielded = true;
  });
  const logFrame = encodeRpcNotification("notifications/message", {
    level: "info",
    data: "discarded",
  });
  for (let frame = 0; frame < 300; frame++) floodTransport.push(logFrame);
  await expect(floodEnable).rejects.toThrow("frame limit");
  expect(eventLoopYielded).toBe(true);
});
