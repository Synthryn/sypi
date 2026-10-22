import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { PluginHostEffectSpec } from "../../../../protocol/src/plugin-host-contract.ts";
import { EffectRefusal, type EffectBackendContext } from "../effects.ts";
import { PrivateNetworkDestinations } from "./destinations.ts";
import {
  NetworkRequestBackend,
  type NetworkCredentialResolver,
  type NetworkResolver,
} from "./network.ts";

// ES2022-compatible event synchronization.
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
const resolver: NetworkResolver = async () => [{ address: "127.0.0.1", family: 4 }];
const credential: NetworkCredentialResolver = async () => ({});
async function setup(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-network-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const store = new PrivateNetworkDestinations(join(root, "private"), workspace);
  const server = createServer(handler);
  const listening = gate();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing address");
  const input = {
    id: "webhook",
    url: `http://localhost:${address.port}/`,
    method: "POST" as const,
    allowPrivateAddresses: true,
    loopbackDevelopment: true,
    credentialReference: null,
  };
  const destination = store.setFromUser(input);
  const effect: Extract<PluginHostEffectSpec, { kind: "network.request" }> = {
    kind: "network.request",
    destinationId: destination.id,
    destinationRevision: destination.revision,
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "notice",
  };
  const context = {
    signal: new AbortController().signal,
    deadline: performance.now() + 2000,
  } as EffectBackendContext;
  return {
    store,
    input,
    effect,
    context,
    resolver,
    credential,
    async close() {
      server.closeAllConnections();
      const closed = gate();
      server.close(() => closed.resolve());
      await closed.promise;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("webhook rechecks destination authority and never retries uncertain delivery", async () => {
  let deliveries = 0;
  const s = await setup((req) => {
    deliveries++;
    req.socket.destroy();
  });
  try {
    const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
    const slot = await backend.prepare(s.effect, s.context);
    s.store.setFromUser(s.input);
    await expect(slot.dispatch()).rejects.toBeInstanceOf(EffectRefusal);
    slot.release();
    expect(deliveries).toBe(0);
    const current = s.store.setFromUser(s.input);
    const uncertain = await backend.prepare(
      { ...s.effect, destinationRevision: current.revision },
      s.context,
    );
    await expect(uncertain.dispatch()).rejects.toThrow("delivery unknown");
    await expect(uncertain.dispatch()).rejects.toBeInstanceOf(EffectRefusal);
    uncertain.release();
    expect(deliveries).toBe(1);
  } finally {
    await s.close();
  }
});

it("private network and redirect targets are refused", async () => {
  let deliveries = 0;
  const s = await setup((_req, res) => {
    deliveries++;
    res.writeHead(302, { location: "http://127.0.0.2/private" });
    res.end("redirect");
  });
  try {
    const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
    for (const address of [
      "10.0.0.1",
      "169.254.1.1",
      "127.0.0.1",
      "224.0.0.1",
      "::1",
      "::ffff:127.0.0.1",
      "2001:db8::1",
    ]) {
      const destination = s.store.setFromUser({
        ...s.input,
        url: "https://example.invalid/",
        allowPrivateAddresses: false,
        loopbackDevelopment: false,
      });
      const denied = new NetworkRequestBackend(s.store, s.credential, async () => [
        { address, family: address.includes(":") ? 6 : 4 },
      ]);
      await expect(
        denied.prepare({ ...s.effect, destinationRevision: destination.revision }, s.context),
      ).rejects.toBeInstanceOf(EffectRefusal);
    }
    const destination = s.store.setFromUser(s.input);
    const slot = await backend.prepare(
      { ...s.effect, destinationRevision: destination.revision },
      s.context,
    );
    expect(await slot.dispatch()).toEqual({ statusCode: 302, body: "redirect" });
    slot.release();
    expect(deliveries).toBe(1);
  } finally {
    await s.close();
  }
});

it("credential headers cannot be supplied by the package", async () => {
  const s = await setup((req, res) => {
    expect(req.headers.authorization).toBe("Bearer host-secret");
    res.end("ok");
  });
  try {
    const destination = s.store.setFromUser({ ...s.input, credentialReference: "profile-token" });
    const backend = new NetworkRequestBackend(
      s.store,
      async (reference, dest) => {
        expect(reference).toBe("profile-token");
        expect(dest.revision).toBe(destination.revision);
        return { Authorization: "Bearer host-secret" };
      },
      s.resolver,
    );
    const effect = { ...s.effect, destinationRevision: destination.revision };
    for (const name of [
      "Host",
      "AUTHORIZATION",
      "Cookie",
      "Proxy-Test",
      "x-api-key",
      "Content-Length",
    ]) {
      await expect(
        backend.prepare({ ...effect, headers: { [name]: "injected" } }, s.context),
      ).rejects.toBeInstanceOf(EffectRefusal);
    }
    const slot = await backend.prepare(effect, s.context);
    expect(await slot.dispatch()).toEqual({ statusCode: 200, body: "ok" });
    slot.release();
  } finally {
    await s.close();
  }
});

it("dns rebinding cannot change the pinned address", async () => {
  let deliveries = 0;
  let resolutions = 0;
  const s = await setup((req, res) => {
    deliveries++;
    expect(req.headers.host).toContain("localhost:");
    res.end("pinned");
  });
  try {
    const backend = new NetworkRequestBackend(s.store, s.credential, async () => {
      resolutions++;
      return [{ address: resolutions === 1 ? "127.0.0.1" : "127.0.0.2", family: 4 }];
    });
    const slot = await backend.prepare(s.effect, s.context);
    expect(await slot.dispatch()).toEqual({ statusCode: 200, body: "pinned" });
    slot.release();
    expect(deliveries).toBe(1);
    expect(resolutions).toBe(1);
  } finally {
    await s.close();
  }
});

it("response size and deadline are bounded", async () => {
  let deliveries = 0;
  const observed = gate();
  const s = await setup((_req, res) => {
    deliveries++;
    if (deliveries === 1) res.end("x".repeat(32768));
    else if (deliveries === 2) res.end(Buffer.alloc(32768, 0xff));
    else observed.resolve();
  });
  try {
    const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
    const slot = await backend.prepare(s.effect, s.context);
    expect(await slot.dispatch()).toEqual({ statusCode: 200, body: "x".repeat(16384) });
    slot.release();
    const malformed = await backend.prepare(s.effect, s.context);
    const malformedResponse = await malformed.dispatch();
    expect(malformedResponse).toEqual({ statusCode: 200, body: "\ufffd".repeat(5461) });
    malformed.release();
    await expect(
      backend.prepare({ ...s.effect, body: "x".repeat(16385) }, s.context),
    ).rejects.toBeInstanceOf(EffectRefusal);
    const pendingSlot = await backend.prepare(s.effect, {
      ...s.context,
      deadline: performance.now() + 150,
    });
    const result = pendingSlot.dispatch();
    await Promise.all([expect(result).rejects.toThrow("delivery unknown"), observed.promise]);
    pendingSlot.release();
    expect(deliveries).toBe(3);
    await expect(
      backend.prepare(s.effect, { ...s.context, deadline: performance.now() - 1 }),
    ).rejects.toBeInstanceOf(EffectRefusal);
    const dns = gate();
    const blockedDns = new NetworkRequestBackend(s.store, s.credential, async () => {
      await dns.promise;
      return [{ address: "127.0.0.1", family: 4 }];
    });
    try {
      await expect(
        blockedDns.prepare(s.effect, {
          ...s.context,
          deadline: performance.now() + 25,
        }),
      ).rejects.toBeInstanceOf(EffectRefusal);
    } finally {
      dns.resolve();
    }
    expect(deliveries).toBe(3);
  } finally {
    await s.close();
  }
});
