import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { PluginHostEffectSpec } from "../../../../../packages/protocol/src/plugin-host-contract.ts";
import type { NetworkResolver } from "../../../../../packages/runtime/src/network-address.ts";
import {
  EffectFailure,
  EffectRefusal,
  type EffectBackendContext,
} from "../../../../../packages/runtime/src/plugins/effects.ts";
import {
  PrivateNetworkDestinations,
  type NetworkDestination,
} from "../../../../../packages/runtime/src/plugins/backends/destinations.ts";
import { NetworkRequestBackend } from "../../../../../packages/runtime/src/plugins/backends/network.ts";
import {
  createDownload,
  releaseDownload,
  saveResponse,
} from "../../../../../packages/runtime/src/plugins/backends/network-files.ts";

const resolver: NetworkResolver = async () => [{ address: "127.0.0.1", family: 4 }];
const TOKEN = "image-token-0123456789";

async function setup(
  handler: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void,
  limit = 4 * 1024 * 1024,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-network-files-")));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const store = new PrivateNetworkDestinations(join(root, "private"), workspace);
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (chunk: Buffer) => parts.push(chunk));
    req.on("end", () => handler(req, res, Buffer.concat(parts)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing address");
  const base = {
    id: "images",
    url: `http://images.test:${address.port}/v1/images/generations`,
    method: "POST" as const,
    allowPrivateAddresses: true,
    loopbackDevelopment: true,
    credentialReference: null,
    maxFileBytes: limit,
  };
  const context = {
    signal: new AbortController().signal,
    deadline: performance.now() + 5000,
    assertCurrent() {},
  } as EffectBackendContext;
  const backend = new NetworkRequestBackend(
    store,
    async () => ({ Authorization: `Bearer ${TOKEN}` }),
    resolver,
    workspace,
  );
  const run = async (
    destination: Omit<NetworkDestination, "revision">,
    extra: Partial<Extract<PluginHostEffectSpec, { kind: "network.request" }>>,
  ) => {
    const saved = store.setFromUser(destination);
    const slot = await backend.prepare(
      {
        kind: "network.request",
        destinationId: saved.id,
        destinationRevision: saved.revision,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        ...extra,
      },
      context,
    );
    try {
      return await slot.dispatch();
    } finally {
      slot.release();
    }
  };
  return {
    workspace,
    base,
    run,
    prepareOnly: (
      destination: Omit<NetworkDestination, "revision">,
      extra: Partial<Extract<PluginHostEffectSpec, { kind: "network.request" }>>,
    ) => run(destination, extra),
    async close() {
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("saves a response far larger than a host frame, byte for byte, without overwriting", async () => {
  const payload = randomBytes(3 * 1024 * 1024);
  let deliveries = 0;
  const s = await setup((_req, res) => {
    deliveries++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(payload);
  });
  try {
    const target = join(s.workspace, "out.bin");
    const result = await s.run(s.base, { saveTo: target });
    expect(result).toEqual({ statusCode: 200, body: "", savedBytes: payload.length });
    expect(readFileSync(target).equals(payload)).toBe(true);
    await expect(s.run(s.base, { saveTo: target })).rejects.toBeInstanceOf(EffectFailure);
    expect(deliveries).toBe(1);
    expect(readFileSync(target).equals(payload)).toBe(true);
    const link = join(s.workspace, "link.bin");
    symlinkSync(join(s.workspace, "elsewhere.bin"), link);
    await expect(s.run(s.base, { saveTo: link })).rejects.toBeInstanceOf(EffectFailure);
    expect(existsSync(join(s.workspace, "elsewhere.bin"))).toBe(false);
  } finally {
    await s.close();
  }
});

it("keeps no file for an error status, an oversized body or a missing size grant", async () => {
  let mode = "error";
  const s = await setup((_req, res) => {
    if (mode === "error") res.writeHead(500).end("upstream broke");
    else res.end(Buffer.alloc(8192, 1));
  });
  try {
    const target = join(s.workspace, "out.bin");
    expect(await s.run(s.base, { saveTo: target })).toEqual({
      statusCode: 500,
      body: "upstream broke",
    });
    mode = "big";
    expect(await s.run({ ...s.base, maxFileBytes: 4096 }, { saveTo: target })).toEqual({
      statusCode: 200,
      body: "",
      bodyWithheld: "response-body-limit",
    });
    expect(readdirSync(s.workspace)).toEqual([]);
    const { maxFileBytes: _ignored, ...withoutGrant } = s.base;
    await expect(s.run(withoutGrant, { saveTo: target })).rejects.toBeInstanceOf(EffectRefusal);
  } finally {
    await s.close();
  }
});

it("refuses paths outside the workspace and relative paths", async () => {
  const s = await setup((_req, res) => res.end("x"));
  try {
    for (const saveTo of [
      join(s.workspace, "..", "escape.bin"),
      join(s.workspace, "missing-dir", "out.bin"),
      "out.bin",
    ])
      await expect(s.run(s.base, { saveTo })).rejects.toBeInstanceOf(EffectRefusal);
  } finally {
    await s.close();
  }
});

it("withholds a saved body that echoes the stored credential", async () => {
  const s = await setup((_req, res) => {
    res.end(`{"data":"${"a".repeat(70000)}${TOKEN}"}`);
  });
  try {
    const credentialed = {
      ...s.base,
      credentialReference: "images-token",
      returnCredentialedResponseBody: true,
    };
    const target = join(s.workspace, "out.json");
    expect(await s.run(credentialed, { saveTo: target })).toEqual({
      statusCode: 200,
      body: "",
      bodyWithheld: "credential-bearing response withheld",
    });
    const { returnCredentialedResponseBody: _flag, ...closed } = credentialed;
    expect(await s.run(closed, { saveTo: target })).toEqual({
      statusCode: 200,
      body: "",
      bodyWithheld: "credential-bearing response withheld",
    });
    expect(readdirSync(s.workspace)).toEqual([]);
  } finally {
    await s.close();
  }
});

it("saves a clean credentialed response when the destination returns bodies", async () => {
  const s = await setup((req, res) => {
    expect(req.headers.authorization).toBe(`Bearer ${TOKEN}`);
    res.end("clean");
  });
  try {
    const target = join(s.workspace, "out.json");
    const result = await s.run(
      { ...s.base, credentialReference: "images-token", returnCredentialedResponseBody: true },
      { saveTo: target },
    );
    expect(result).toEqual({ statusCode: 200, body: "", savedBytes: 5 });
    expect(readFileSync(target, "utf8")).toBe("clean");
  } finally {
    await s.close();
  }
});

it("sends a workspace file as the body with its exact length", async () => {
  const payload = randomBytes(300_000);
  const received: { length: string | undefined; body: Buffer }[] = [];
  const s = await setup((req, res, body) => {
    received.push({ length: req.headers["content-length"], body });
    res.end("ok");
  });
  try {
    const source = join(s.workspace, "upload.bin");
    writeFileSync(source, payload);
    const result = await s.run(s.base, { body: "", bodyFile: source });
    expect(result).toEqual({ statusCode: 200, body: "ok" });
    expect(received[0]?.length).toBe(String(payload.length));
    expect(received[0]?.body.equals(payload)).toBe(true);
  } finally {
    await s.close();
  }
});

it("refuses to send a file that is too large, linked, missing or beside a text body", async () => {
  let deliveries = 0;
  const s = await setup((_req, res) => {
    deliveries++;
    res.end("ok");
  });
  try {
    const big = join(s.workspace, "big.bin");
    writeFileSync(big, Buffer.alloc(5000));
    const link = join(s.workspace, "link.bin");
    symlinkSync(big, link);
    const limited = { ...s.base, maxFileBytes: 4096 };
    await expect(s.run(limited, { body: "", bodyFile: big })).rejects.toBeInstanceOf(EffectFailure);
    await expect(s.run(s.base, { body: "", bodyFile: link })).rejects.toBeInstanceOf(EffectFailure);
    await expect(
      s.run(s.base, { body: "", bodyFile: join(s.workspace, "none.bin") }),
    ).rejects.toBeInstanceOf(EffectFailure);
    await expect(s.run(s.base, { body: "text", bodyFile: big })).rejects.toBeInstanceOf(
      EffectRefusal,
    );
    expect(deliveries).toBe(0);
  } finally {
    await s.close();
  }
});

it("finds a credential split across response chunks and stops writing", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-save-"));
  const path = join(root, "out");
  const fd = createDownload(path);
  if (fd === undefined) throw new Error("no file");
  const response = new PassThrough();
  Object.assign(response, { headers: {} });
  const pending = saveResponse(response as unknown as IncomingMessage, fd, 1 << 20, [
    Buffer.from(TOKEN),
  ]);
  response.write(`data ${TOKEN.slice(0, 7)}`);
  response.write(`${TOKEN.slice(7)} more`);
  expect(await pending).toEqual({ withheld: "credential-bearing response withheld" });
  releaseDownload(fd, path, false);
  expect(existsSync(path)).toBe(false);
  rmSync(root, { recursive: true, force: true });
});
