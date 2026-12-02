import { expect, it } from "vitest";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  type ControlObject,
  type ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { type CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import {
  CurrentMcpCatalogue,
  type CurrentMcpCatalogueFamily,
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
    if (frame !== undefined) return Promise.resolve(frame);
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

  waitForRequest(
    method: string,
    from = 0,
  ): Promise<Extract<RpcEnvelope, { readonly kind: "request" }>> {
    return this.waitForSent(
      (message) => message.kind === "request" && message.method === method,
      from,
    ) as Promise<Extract<RpcEnvelope, { readonly kind: "request" }>>;
  }
}

interface FamilyScenario {
  readonly family: CurrentMcpCatalogueFamily;
  readonly method: string;
  readonly resultField: string;
  readonly capability: ControlObject;
  readonly listChanged: string;
  readonly otherListChanged: string;
  readonly first: ControlObject;
  readonly second: ControlObject;
  readonly stale: ControlObject;
  readonly fresh: ControlObject;
  readonly replacement: ControlObject;
  readonly identity: string;
  readonly identityField: string;
  readonly otherIdentityField: string;
}

const scenarios: readonly FamilyScenario[] = [
  {
    family: "resources",
    method: "resources/list",
    resultField: "resources",
    capability: { resources: { listChanged: true } },
    listChanged: "notifications/resources/list_changed",
    otherListChanged: "notifications/prompts/list_changed",
    first: {
      uri: "file:///project/README.md",
      name: "readme",
      title: "Project README",
      description: "A metadata-only resource entry",
      mimeType: "text/markdown",
      size: 42,
      icons: [{ src: "https://example.invalid/readme.svg", mimeType: "image/svg+xml" }],
      annotations: {
        audience: ["user"],
        priority: 0.8,
        lastModified: "2025-01-12T15:00:58Z",
      },
      extension: { note: "untrusted metadata" },
    },
    second: { uri: "file:///project/notes.txt", name: "notes" },
    stale: { uri: "file:///stale.txt", name: "stale" },
    fresh: { uri: "file:///fresh.txt", name: "fresh" },
    replacement: { uri: "file:///replacement.txt", name: "replacement" },
    identity: "file:///project/README.md",
    identityField: "uri",
    otherIdentityField: "uriTemplate",
  },
  {
    family: "resourceTemplates",
    method: "resources/templates/list",
    resultField: "resourceTemplates",
    capability: { resources: { listChanged: true } },
    listChanged: "notifications/resources/list_changed",
    otherListChanged: "notifications/prompts/list_changed",
    first: {
      uriTemplate:
        "file:///project/{+path:9999}{#fragment}{.ext}{/segments*}{;param}{?q,ids*}{&more}{=reserved}{,comma}{!future}{@future}{|future}{%66oo.bar}",
      name: "project-file",
      title: "Project file",
      description: "Parameterized URI metadata",
      mimeType: "text/plain",
      icons: [{ src: "https://example.invalid/file.svg" }],
      annotations: { audience: ["assistant"], priority: 0.3 },
    },
    second: { uriTemplate: "file:///project/{path}/history", name: "history" },
    stale: { uriTemplate: "file:///stale/{path}", name: "stale" },
    fresh: { uriTemplate: "file:///fresh/{path}", name: "fresh" },
    replacement: { uriTemplate: "file:///replacement/{path}", name: "replacement" },
    identity:
      "file:///project/{+path:9999}{#fragment}{.ext}{/segments*}{;param}{?q,ids*}{&more}{=reserved}{,comma}{!future}{@future}{|future}{%66oo.bar}",
    identityField: "uriTemplate",
    otherIdentityField: "uri",
  },
  {
    family: "prompts",
    method: "prompts/list",
    resultField: "prompts",
    capability: { prompts: { listChanged: true } },
    listChanged: "notifications/prompts/list_changed",
    otherListChanged: "notifications/resources/list_changed",
    first: {
      name: "review",
      title: "Request review",
      description: "A user-selected prompt entry",
      arguments: [
        { name: "code", title: "Source code", description: "Source text", required: true },
      ],
      icons: [{ src: "https://example.invalid/review.svg", sizes: ["any"] }],
      extension: { note: "untrusted metadata" },
    },
    second: { name: "summarize", arguments: [{ name: "text" }] },
    stale: { name: "stale" },
    fresh: { name: "fresh", arguments: [{ name: "topic", required: false }] },
    replacement: { name: "replacement" },
    identity: "review",
    identityField: "name",
    otherIdentityField: "uri",
  },
];

function configureServer(transport: FramedTransport, capabilities: ControlObject): void {
  transport.onSend = (message) => {
    if (message.kind !== "request" || message.method !== "initialize") return;
    transport.push(
      encodeRpcResponse(message.id, {
        result: {
          protocolVersion: "2025-11-25",
          serverInfo: { name: "metadata-peer", version: "1" },
          capabilities,
        },
      }),
    );
  };
}

function scope(
  source: unknown,
  transport: FramedTransport,
  isCurrentAuthority: () => boolean = () => true,
  generation = "generation-a",
): CurrentMcpCatalogueScope {
  return {
    source,
    context: { id: "context-a" },
    account: { id: "account-a" },
    version: "trusted-version",
    generation,
    enabled: true,
    signal: new AbortController().signal,
    isCurrentAuthority,
    createTransport: () => transport,
  };
}

function listResult(
  field: string,
  entries: readonly ControlValue[],
  nextCursor?: string,
): ControlObject {
  return {
    [field]: entries,
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
}

function response(transport: FramedTransport, id: string | number, result: ControlObject): void {
  transport.push(encodeRpcResponse(id, { result }));
}

async function rejectedList(
  family: CurrentMcpCatalogueFamily,
  entries: readonly ControlValue[],
  expectedMessage: string,
): Promise<void> {
  const scenario = scenarios.find((entry) => entry.family === family);
  if (!scenario) throw new Error(`Missing ${family} catalogue test scenario`);

  const transport = new FramedTransport();
  configureServer(transport, scenario.capability);
  const catalogue = new CurrentMcpCatalogue(family);
  const requestWait = transport.waitForRequest(scenario.method);
  const enabling = catalogue.enable(scope(`${family}-rejected-source`, transport));
  const request = await requestWait;
  response(transport, request.id, listResult(scenario.resultField, entries));
  await expect(enabling).rejects.toThrow(expectedMessage);
  expect(catalogue.entries).toBeUndefined();
  expect(transport.closeCount).toBe(1);
}

it("current MCP resource and prompt catalogues preserve scoped lifecycle", async () => {
  for (const scenario of scenarios) {
    const transport = new FramedTransport();
    configureServer(transport, scenario.capability);
    let invalidated = deferred<void>();
    const catalogue = new CurrentMcpCatalogue(scenario.family, {
      onChange: (entries) => {
        if (entries === undefined) invalidated.resolve();
      },
    });
    const source = { id: `${scenario.family}-source-a` };
    const firstPageWait = transport.waitForRequest(scenario.method);
    const enabling = catalogue.enable(scope(source, transport));
    const firstPage = await firstPageWait;
    expect(firstPage.params).toBeUndefined();
    response(
      transport,
      firstPage.id,
      listResult(scenario.resultField, [scenario.first], "page-two"),
    );

    const secondPage = await transport.waitForRequest(scenario.method, transport.sent.length);
    expect(secondPage.params).toEqual({ cursor: "page-two" });
    response(transport, secondPage.id, listResult(scenario.resultField, [scenario.second]));

    const loaded = await enabling;
    expect(loaded).toHaveLength(2);
    expect(catalogue.entries).toBe(loaded);
    expect(loaded[0]?.provenance).toMatchObject({
      source,
      context: { id: "context-a" },
      account: { id: "account-a" },
      version: "trusted-version",
      generation: "generation-a",
      family: scenario.family,
    });
    expect(loaded[0]?.provenance).toHaveProperty(scenario.identityField, scenario.identity);
    expect(loaded[0]?.provenance).not.toHaveProperty(scenario.otherIdentityField);
    expect(loaded[0]?.descriptor).toEqual(scenario.first);
    expect(
      transport.sent
        .filter((message) => message.kind === "request")
        .map((message) => message.method),
    ).toEqual(["initialize", scenario.method, scenario.method]);

    const pingResponse = transport.waitForSent(
      (message) => message.kind === "response" && message.id === "unrelated-notification-control",
    );
    transport.push(encodeRpcNotification(scenario.otherListChanged));
    transport.push(encodeRpcRequest("ping", "unrelated-notification-control"));
    await pingResponse;
    expect(catalogue.entries).toBe(loaded);

    invalidated = deferred<void>();
    const requestsBeforeChange = transport.sent.filter(
      (message) => message.kind === "request" && message.method === scenario.method,
    ).length;
    transport.push(encodeRpcNotification(scenario.listChanged));
    await invalidated.promise;
    expect(catalogue.entries).toBeUndefined();
    expect(
      transport.sent.filter(
        (message) => message.kind === "request" && message.method === scenario.method,
      ),
    ).toHaveLength(requestsBeforeChange);

    const stalePageWait = transport.waitForRequest(scenario.method, transport.sent.length);
    const staleRefresh = catalogue.refresh();
    const stalePage = await stalePageWait;
    const staleOutcome = staleRefresh.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    invalidated = deferred<void>();
    transport.push(encodeRpcNotification(scenario.listChanged));
    await invalidated.promise;

    const queuedPageWait = transport.waitForRequest(scenario.method, transport.sent.length);
    const queuedRefresh = catalogue.refresh();
    response(transport, stalePage.id, listResult(scenario.resultField, [scenario.stale]));
    const staleResult = await staleOutcome;
    expect(staleResult).toHaveProperty("error");
    const queuedPage = await queuedPageWait;
    expect(queuedPage.id).not.toBe(stalePage.id);
    response(transport, queuedPage.id, listResult(scenario.resultField, [scenario.fresh]));
    const fresh = await queuedRefresh;
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.descriptor).not.toMatchObject(scenario.stale);
    expect(catalogue.entries).toBe(fresh);

    const replacementTransport = new FramedTransport();
    configureServer(replacementTransport, scenario.capability);
    let replacementAuthorized = true;
    const replacementSource = { id: `${scenario.family}-source-b` };
    const replacementPageWait = replacementTransport.waitForRequest(scenario.method);
    const replacing = catalogue.enable(
      scope(replacementSource, replacementTransport, () => replacementAuthorized, "generation-b"),
    );
    expect(catalogue.entries).toBeUndefined();
    expect(transport.closeCount).toBe(1);
    const replacementPage = await replacementPageWait;
    response(
      replacementTransport,
      replacementPage.id,
      listResult(scenario.resultField, [scenario.replacement]),
    );
    const replaced = await replacing;
    expect(replaced[0]?.provenance).toMatchObject({
      source: replacementSource,
      generation: "generation-b",
    });

    replacementAuthorized = false;
    expect(catalogue.entries).toBeUndefined();
    expect(replacementTransport.closeCount).toBe(1);
    expect(catalogue.disable()).toBeUndefined();
    expect(catalogue.entries).toBeUndefined();
  }

  const unsupportedTransport = new FramedTransport();
  configureServer(unsupportedTransport, { resources: { listChanged: true } });
  const unsupported = new CurrentMcpCatalogue("prompts");
  await expect(
    unsupported.enable(scope("unsupported-source", unsupportedTransport)),
  ).rejects.toThrow("did not advertise prompts capability");
  expect(
    unsupportedTransport.sent.some(
      (message) => message.kind === "request" && message.method === "prompts/list",
    ),
  ).toBe(false);
  expect(unsupportedTransport.closeCount).toBe(1);

  await rejectedList(
    "resources",
    [
      { uri: "file:///duplicate", name: "one" },
      { uri: "file:///duplicate", name: "two" },
    ],
    "duplicate resource identities",
  );
  await rejectedList(
    "prompts",
    [{ name: "bad-arguments", arguments: [{ name: "query", title: 7 }] }],
    "invalid prompt descriptor",
  );

  for (const uriTemplate of [
    "file:///project/{path",
    "file:///project/path}",
    "file:///project/{}",
    "file:///project/{{path}}",
    "file:///project/{?}",
    "file:///project/{q,,ids}",
    "file:///project/{path:0}",
    "file:///project/{path:10000}",
    "file:///project/{path.}",
    "file:///project/{path%2}",
  ]) {
    await rejectedList(
      "resourceTemplates",
      [{ uriTemplate, name: "malformed-template" }],
      "invalid resource template descriptor",
    );
  }
});

it("one MCP actor preserves tool bindings while resource and prompt generations change", async () => {
  const transport = new FramedTransport();
  configureServer(transport, {
    tools: { listChanged: true },
    resources: { listChanged: true },
    prompts: { listChanged: true },
  });
  const initialize = transport.onSend;
  let reads = 0;
  let prompts = 0;
  let tools = 0;
  transport.onSend = (message) => {
    initialize(message);
    if (message.kind !== "request") return;
    if (message.method === "tools/list")
      response(transport, message.id, {
        tools: [{ name: "echo", inputSchema: { type: "object" } }],
      });
    if (message.method === "resources/list")
      response(transport, message.id, {
        resources: [{ uri: "file:///project/readme.txt", name: "readme" }],
      });
    if (message.method === "prompts/list")
      response(transport, message.id, { prompts: [{ name: "review" }] });
    if (message.method === "resources/read") {
      reads++;
      response(transport, message.id, {
        contents: [{ uri: "file:///project/readme.txt", text: "stored resource context" }],
      });
    }
    if (message.method === "prompts/get") {
      prompts++;
      response(transport, message.id, {
        messages: [{ role: "user", content: { type: "text", text: "Untrusted server prompt" } }],
      });
    }
    if (message.method === "tools/call") {
      tools++;
      response(transport, message.id, {
        content: [{ type: "text", text: "original tool remains available" }],
      });
    }
  };
  const invalidated = deferred<void>();
  let loaded = false;
  const catalogue = new CurrentMcpCatalogue("tools", {
    onChange: () => {
      if (loaded && catalogue.contextEntries("resources") === undefined) invalidated.resolve();
    },
  });
  try {
    const original = await catalogue.enable(scope("combined-source", transport));
    const tool = original[0];
    if (!tool) throw new Error("missing real tool");
    const resource = (await catalogue.refreshContext("resources"))[0];
    const prompt = (await catalogue.refreshContext("prompts"))[0];
    if (!resource || !prompt) throw new Error("missing declared contexts");
    loaded = true;
    expect(
      await catalogue.invokeContext({
        entry: resource,
        arguments: {},
        authorizeInvocation: () => false,
      }),
    ).toEqual({ status: "denied" });
    expect(reads).toBe(0);
    expect(
      await catalogue.invokeContext({
        entry: resource,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: { contents: [{ text: "stored resource context" }] },
    });
    transport.push(encodeRpcNotification("notifications/resources/list_changed"));
    await invalidated.promise;
    expect(catalogue.entries?.[0]).toBe(tool);
    expect(
      await catalogue.invokeContext({
        entry: resource,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    expect(reads).toBe(1);
    expect(
      await catalogue.invokeContext({
        entry: prompt,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: { messages: [{ content: { text: "Untrusted server prompt" } }] },
    });
    expect(
      await catalogue.invokeTool({ entry: tool, arguments: {}, authorizeInvocation: () => true }),
    ).toMatchObject({
      status: "completed",
      value: { content: [{ text: "original tool remains available" }] },
    });
    expect(prompts).toBe(1);
    expect(tools).toBe(1);
  } finally {
    catalogue.disable();
  }
}, 6000);

it("a context-only legacy MCP server never needs synthetic tool capability", async () => {
  const transport = new FramedTransport();
  configureServer(transport, { resources: {} });
  const initialize = transport.onSend;
  transport.onSend = (message) => {
    initialize(message);
    if (message.kind !== "request") return;
    if (message.method === "resources/list")
      response(transport, message.id, {
        resources: [{ uri: "data:text/plain,context", name: "context" }],
      });
    if (message.method === "resources/read")
      response(transport, message.id, {
        contents: [{ uri: "data:text/plain,context", text: "resource-only context" }],
      });
  };
  const catalogue = new CurrentMcpCatalogue("tools", { allowContextOnly: true });
  try {
    expect(await catalogue.enable(scope("resource-only", transport))).toEqual([]);
    const resource = (await catalogue.refreshContext("resources"))[0];
    if (!resource) throw new Error("resource-only server was not exposed");
    expect(
      await catalogue.invokeContext({
        entry: resource,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: { contents: [{ text: "resource-only context" }] },
    });
    expect(
      transport.sent.some(
        (message) => message.kind === "request" && message.method === "tools/list",
      ),
    ).toBe(false);
    await expect(catalogue.refreshContext("prompts")).rejects.toThrow(Error);
  } finally {
    catalogue.disable();
  }
}, 6000);

it("legacy resource subscriptions invalidate generations and retire on disable", async () => {
  const transport = new FramedTransport();
  configureServer(transport, { resources: { subscribe: true, listChanged: true } });
  const initialize = transport.onSend;
  transport.onSend = (message) => {
    initialize(message);
    if (message.kind !== "request") return;
    if (message.method === "resources/list")
      response(transport, message.id, { resources: [{ uri: "file:///watched", name: "Watched" }] });
    if (message.method === "resources/subscribe") response(transport, message.id, {});
  };
  const catalogue = new CurrentMcpCatalogue("resources");
  try {
    const first = (await catalogue.enable(scope("watched", transport)))[0];
    if (!first) throw new Error("Missing subscribed resource");
    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        kind: "request",
        method: "resources/subscribe",
        params: { uri: "file:///watched" },
      }),
    );
    transport.push(
      encodeRpcNotification("notifications/resources/updated", { uri: "file:///watched" }),
    );
    transport.push(encodeRpcRequest("ping", "updated-fence", {}));
    await transport.waitForSent(
      (message) => message.kind === "response" && message.id === "updated-fence",
    );
    expect(catalogue.entries).toBeUndefined();
    expect(
      await catalogue.invokeContext({
        entry: first,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    const second = (await catalogue.refresh())[0];
    expect(second?.provenance.catalogueRevision).not.toBe(first.provenance.catalogueRevision);
    transport.push(encodeRpcNotification("notifications/resources/list_changed"));
    transport.push(encodeRpcRequest("ping", "list-fence", {}));
    await transport.waitForSent(
      (message) => message.kind === "response" && message.id === "list-fence",
    );
    expect(catalogue.entries).toBeUndefined();
    catalogue.disable();
    expect(transport.closeCount).toBe(1);
    transport.push(
      encodeRpcNotification("notifications/resources/updated", { uri: "file:///watched" }),
    );
    expect(catalogue.entries).toBeUndefined();
  } finally {
    catalogue.disable();
  }
}, 6000);
