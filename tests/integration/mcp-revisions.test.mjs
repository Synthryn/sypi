import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import test from "node:test";
import { httpRevisionFixture } from "../fixtures/mcp-revisions.mjs";
import { CurrentMcpCatalogue } from "../../packages/runtime/src/mcp/tool-catalogue.ts";
import { initializeCurrentMcp } from "../../packages/runtime/src/mcp/current-lifecycle.ts";
import { createStatelessHttpTransport } from "../../packages/runtime/src/mcp/streamable-http-transport.ts";
import { createLegacySseTransport } from "../../packages/runtime/src/mcp/legacy-sse-transport.ts";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const limits = {
  maxResponseBytes: 262144,
  maxSseEventBytes: 262144,
  maxSseLineBytes: 65536,
  maxQueuedFrames: 32,
  maxQueuedBytes: 262144,
  maxReceivedFrames: 256,
  maxReceivedBytes: 1048576,
  maxActiveRequests: 4,
  maxLifetimeMs: 10000,
};
const encoder = new TextEncoder();

async function stdioFixture(version) {
  const child = spawn(
    process.execPath,
    [new URL("../fixtures/mcp-revisions.mjs", import.meta.url).pathname, version],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout });
  const queue = [];
  const waiters = [];
  const sent = [];
  let progress;
  const progressed = new Promise((resolve) => {
    progress = resolve;
  });
  lines.on("line", (line) => {
    if (JSON.parse(line).method === "notifications/progress") progress();
    const frame = encoder.encode(line + "\n");
    const receiver = waiters.shift();
    if (receiver) receiver.resolve(frame);
    else queue.push(frame);
  });
  const stop = () => {
    for (const waiter of waiters.splice(0)) waiter.reject(new Error("stdio fixture closed"));
    child.stdin.end();
  };
  return {
    sent,
    progressed,
    closed,
    transport: {
      async send(frame) {
        sent.push(JSON.parse(new TextDecoder().decode(frame)));
        child.stdin.write(frame);
      },
      receive() {
        return queue.length
          ? Promise.resolve(queue.shift())
          : new Promise((resolve, reject) => waiters.push({ resolve, reject }));
      },
      close: stop,
    },
  };
}

for (const version of versions) {
  for (const kind of ["stdio", "http"]) {
    void test(`MCP ${version} ${kind}: negotiate, call, disable`, { timeout: 10000 }, async () => {
      const fixture =
        kind === "stdio" ? await stdioFixture(version) : await httpRevisionFixture(version);
      const controller = new AbortController();
      const catalogue = new CurrentMcpCatalogue("tools");
      try {
        const [entry] = await catalogue.enable({
          source: "fixture",
          context: "test",
          account: "anonymous",
          version: "1",
          generation: 1,
          enabled: true,
          protocolVersion: version,
          signal: controller.signal,
          isCurrentAuthority: () => true,
          createTransport: (signal) =>
            kind === "stdio"
              ? fixture.transport
              : (version === "2024-11-05"
                  ? createLegacySseTransport
                  : createStatelessHttpTransport)({
                  protocolVersion: version,
                  endpoint: fixture.endpoint,
                  fetch,
                  signal,
                  isCurrentAuthority: () => true,
                  limits,
                }),
        });
        const messages = kind === "stdio" ? fixture.sent : fixture.messages;
        assert.equal(
          messages.find((message) => message.method === "initialize").params.protocolVersion,
          version,
        );
        assert.equal(entry.provenance.name, "echo");
        const result = await catalogue.invokeTool({
          entry,
          arguments: {},
          authorizeInvocation: () => true,
        });
        assert.equal(result.status, "completed");
        assert.deepEqual(result.value.content, [
          Object.assign(Object.create(null), { type: "text", text: version }),
        ]);
        if (["2025-06-18", "2025-11-25"].includes(version))
          assert.deepEqual(
            result.value.structuredContent,
            Object.assign(Object.create(null), { revision: version }),
          );
        controller.abort();
        assert.equal(catalogue.entries, undefined);
        assert.deepEqual(
          await catalogue.invokeTool({ entry, arguments: {}, authorizeInvocation: () => true }),
          { status: "denied" },
        );
      } finally {
        catalogue.disable();
        if (kind === "stdio") await fixture.closed;
        else await fixture.close();
      }
    });
  }
  void test(`MCP ${version}: cancel in-flight call`, { timeout: 10000 }, async () => {
    const fixture = await stdioFixture(version);
    const catalogue = new CurrentMcpCatalogue("tools");
    try {
      const [entry] = await catalogue.enable({
        source: "fixture",
        context: "test",
        account: "anonymous",
        version: "1",
        generation: 1,
        enabled: true,
        protocolVersion: version,
        signal: new AbortController().signal,
        isCurrentAuthority: () => true,
        createTransport: () => fixture.transport,
      });
      const controller = new AbortController();
      const invocation = catalogue.invokeTool({
        entry,
        arguments: { wait: true },
        signal: controller.signal,
        authorizeInvocation: () => true,
      });
      await fixture.progressed;
      controller.abort();
      assert.deepEqual(await invocation, { status: "unknown" });
      const call = fixture.sent.find((message) => message.method === "tools/call");
      assert.equal(
        fixture.sent.find((message) => message.method === "notifications/cancelled").params
          .requestId,
        call.id,
      );
      assert.equal(catalogue.entries, undefined);
    } finally {
      catalogue.disable();
      await fixture.closed;
    }
  });
  void test(`MCP ${version}: refuse version mismatch`, { timeout: 10000 }, async () => {
    const fixture = await stdioFixture(version);
    try {
      await assert.rejects(
        initializeCurrentMcp(fixture.transport, {
          protocolVersion: version === "2025-11-25" ? "2025-06-18" : "2025-11-25",
        }),
        /unsupported initialization result/,
      );
    } finally {
      fixture.transport.close();
      await fixture.closed;
    }
  });
  void test(
    `MCP ${version}: refuse unadvertised elicitation and pre-June structured output`,
    { timeout: 10000 },
    async () => {
      const fixture = await stdioFixture(version);
      const errors = [];
      const catalogue = new CurrentMcpCatalogue("tools", {
        onError: (error) => errors.push(error.message),
      });
      try {
        const [entry] = await catalogue.enable({
          source: "fixture",
          context: "test",
          account: "anonymous",
          version: "1",
          generation: 1,
          enabled: true,
          protocolVersion: version,
          signal: new AbortController().signal,
          isCurrentAuthority: () => true,
          createTransport: () => fixture.transport,
        });
        const result = await catalogue.invokeTool({
          entry,
          arguments: { elicit: true },
          authorizeInvocation: () => true,
        });
        assert.equal(result.status, "completed");
        const refusal = fixture.sent.find((message) => message.id === "elicitation");
        assert.equal(refusal.error.code, -32601);
        assert.ok(refusal.error.message.includes("elicitation/create"));
        if (["2024-11-05", "2025-03-26"].includes(version)) {
          assert.deepEqual(
            await catalogue.invokeTool({
              entry,
              arguments: { forceStructured: true },
              authorizeInvocation: () => true,
            }),
            { status: "unknown" },
          );
          assert.ok(errors.some((error) => error.includes("requires revision 2025-06-18")));
        }
      } finally {
        catalogue.disable();
        await fixture.closed;
      }
    },
  );
}

void test("legacy SSE refuses endpoint origin changes and authenticated endpoints", async () => {
  for (const [response, refusal] of [
    [
      new Response("event: endpoint\ndata: http://127.0.0.2/messages\n\n", {
        headers: { "content-type": "text/event-stream" },
      }),
      /approved origin/,
    ],
    // Credentialed endpoints report an explicit authentication failure (SYPI-54).
    [new Response(null, { status: 401 }), /authentication failed \(401\)/],
  ]) {
    await assert.rejects(
      createLegacySseTransport({
        protocolVersion: "2024-11-05",
        endpoint: "http://127.0.0.1:43123/sse",
        fetch: async () => response,
        signal: new AbortController().signal,
        isCurrentAuthority: () => true,
        limits,
      }),
      refusal,
    );
  }
});

void test(
  "legacy SSE disable interrupts a non-cooperating fetch and cancels its late body",
  { timeout: 1000 },
  async () => {
    const controller = new AbortController();
    let completeFetch;
    let cancelled;
    const bodyCancelled = new Promise((resolve) => {
      cancelled = resolve;
    });
    const opening = createLegacySseTransport({
      protocolVersion: "2024-11-05",
      endpoint: "http://127.0.0.1:43123/sse",
      fetch: () =>
        new Promise((resolve) => {
          completeFetch = resolve;
        }),
      signal: controller.signal,
      isCurrentAuthority: () => true,
      limits,
    });
    controller.abort();
    await assert.rejects(opening, /abort/i);
    completeFetch(
      new Response(
        new ReadableStream({
          cancel() {
            cancelled();
          },
        }),
        {
          headers: { "content-type": "text/event-stream" },
        },
      ),
    );
    await bodyCancelled;
  },
);
