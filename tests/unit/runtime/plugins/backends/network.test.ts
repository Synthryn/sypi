import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer, type ServerOptions } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginHostEffectSpec } from "../../../../../packages/protocol/src/plugin-host-contract.ts";
import type { NetworkResolver } from "../../../../../packages/runtime/src/network-address.ts";
import {
  EffectFailure,
  EffectRefusal,
  type EffectBackendContext,
} from "../../../../../packages/runtime/src/plugins/effects.ts";
import {
  MAX_RESPONSE_BYTES,
  PrivateNetworkDestinations,
} from "../../../../../packages/runtime/src/plugins/backends/destinations.ts";
import {
  NetworkRequestBackend,
  type NetworkCredentialResolver,
} from "../../../../../packages/runtime/src/plugins/backends/network.ts";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
afterEach(() => vi.useRealTimers());
const resolver: NetworkResolver = async () => [{ address: "127.0.0.1", family: 4 }];
const credential: NetworkCredentialResolver = async () => ({});
async function setup(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  tls?: (root: string) => ServerOptions,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-network-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const store = new PrivateNetworkDestinations(join(root, "private"), workspace);
  const options = tls?.(root);
  const server = options ? createHttpsServer(options, handler) : createServer(handler);
  const listening = gate();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing address");
  const input = {
    id: "webhook",
    url: `${options ? "https" : "http"}://pinned-destination.test:${address.port}/`,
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
    deadline: performance.now() + 60_000,
    assertCurrent() {},
  } as EffectBackendContext;
  return {
    store,
    input,
    effect,
    context,
    resolver,
    credential,
    options,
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

it("revocation after network dispatch but before socket readiness prevents send beside a permitted control", async () => {
  let deliveries = 0;
  let authorized = true;
  const s = await setup((_req, res) => {
    deliveries++;
    res.end("control");
  });
  s.context.assertCurrent = () => {
    if (!authorized) throw new EffectRefusal("not-authorized");
  };
  const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
  try {
    const prepared = await backend.prepare(s.effect, s.context);
    const pending = prepared.dispatch();
    authorized = false;
    await expect(pending).rejects.toMatchObject({ effects: "none" });
    prepared.release();
    expect(deliveries).toBe(0);
    authorized = true;
    const permitted = await backend.prepare(s.effect, s.context);
    expect(await permitted.dispatch()).toEqual({ statusCode: 200, body: "control" });
    permitted.release();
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
    expect(req.headers["accept-encoding"]).toBe("identity");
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
      "fOrWaRdEd",
      "X-FoRwArDeD-For",
      "x-forwarded-HOST",
      "X-Forwarded-Proto",
      "aCcEpT-EnCoDiNg",
    ]) {
      await expect(
        backend.prepare({ ...effect, headers: { [name]: "injected" } }, s.context),
      ).rejects.toBeInstanceOf(EffectRefusal);
    }
    const slot = await backend.prepare(effect, s.context);
    expect(await slot.dispatch()).toEqual({
      statusCode: 200,
      body: "",
      bodyWithheld: "credential-bearing response withheld",
    });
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
    expect(req.headers.host).toContain("pinned-destination.test:");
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
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pendingSlot = await backend.prepare(s.effect, {
      ...s.context,
      deadline: performance.now() + 60_000,
    });
    const result = pendingSlot.dispatch().catch((error: unknown) => error);
    await observed.promise;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toEqual(new Error("delivery unknown"));
    pendingSlot.release();
    vi.useRealTimers();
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

it("a 'Token token=' credential redacts the bare key reflected in a response", async () => {
  const key = "pd-key+private";
  const s = await setup((req, res) => {
    res.end(JSON.stringify({ header: req.headers.authorization, key, public: "ok" }));
  });
  try {
    const destination = s.store.setFromUser({
      ...s.input,
      credentialReference: "profile-token",
      returnCredentialedResponseBody: true,
    });
    const backend = new NetworkRequestBackend(
      s.store,
      async () => ({ Authorization: `Token token=${key}` }),
      s.resolver,
    );
    const slot = await backend.prepare(
      { ...s.effect, destinationRevision: destination.revision },
      s.context,
    );
    try {
      expect(await slot.dispatch()).toEqual({
        statusCode: 200,
        body: JSON.stringify({ header: "[redacted]", key: "[redacted]", public: "ok" }),
      });
    } finally {
      slot.release();
    }
  } finally {
    await s.close();
  }
});

it("TLS verification cannot be disabled by the environment and accepts a configured CA", async () => {
  let deliveries = 0;
  const s = await setup(
    (_req, res) => {
      deliveries++;
      res.end("trusted");
    },
    (root) => {
      const key = join(root, "key.pem");
      const cert = join(root, "cert.pem");
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-keyout",
          key,
          "-out",
          cert,
          "-days",
          "1",
          "-subj",
          "/CN=pinned-destination.test",
          "-addext",
          "subjectAltName=DNS:pinned-destination.test",
        ],
        { stdio: "ignore", timeout: 10000 },
      );
      return { key: readFileSync(key), cert: readFileSync(cert) };
    },
  );
  const previous = process.env["NODE_TLS_REJECT_UNAUTHORIZED"];
  process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = "0";
  try {
    const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
    const refused = await backend.prepare(s.effect, s.context);
    try {
      const result = refused.dispatch();
      await expect(result).rejects.toBeInstanceOf(EffectFailure);
      await expect(result).rejects.toMatchObject({
        effects: "none",
        message: "not-delivered",
      });
      expect(deliveries).toBe(0);
    } finally {
      refused.release();
    }
    const ca = s.options?.cert?.toString();
    if (!ca) throw new Error("missing test CA");
    const destination = s.store.setFromUser({
      ...s.input,
      ca,
    });
    const trusted = await backend.prepare(
      {
        ...s.effect,
        destinationRevision: destination.revision,
      },
      s.context,
    );
    try {
      expect(await trusted.dispatch()).toEqual({ statusCode: 200, body: "trusted" });
      expect(deliveries).toBe(1);
    } finally {
      trusted.release();
    }
  } finally {
    if (previous === undefined) delete process.env["NODE_TLS_REJECT_UNAUTHORIZED"];
    else process.env["NODE_TLS_REJECT_UNAUTHORIZED"] = previous;
    await s.close();
  }
});

it("opted-in reflected host credentials are redacted without changing response settlement", async () => {
  let deliveries = 0;
  const token = "host-secret+private";
  const basic = `account:${token}`;
  const s = await setup((req, res) => {
    deliveries++;
    if (deliveries === 2) {
      req.socket.destroy(new Error(token));
      return;
    }
    res.end(
      JSON.stringify({
        authorization: req.headers.authorization,
        basic: req.headers["x-basic"],
        token,
        encoded: Buffer.from(token).toString("base64"),
        urlEncoded: encodeURIComponent(token),
        lowercaseEscapes: encodeURIComponent(token).toLowerCase(),
        partialEscapes: token.replace("h", "%68").replace("+", "%2b"),
        decodedBasic: basic,
        public: "nonsecret response",
      }),
    );
  });
  try {
    const destination = s.store.setFromUser({
      ...s.input,
      credentialReference: "profile-token",
      returnCredentialedResponseBody: true,
    });
    const backend = new NetworkRequestBackend(
      s.store,
      async () => ({
        Authorization: `Bearer ${token}`,
        "X-Basic": `Basic ${Buffer.from(basic).toString("base64")}`,
      }),
      s.resolver,
    );
    const effect = { ...s.effect, destinationRevision: destination.revision };
    const slot = await backend.prepare(effect, s.context);
    try {
      expect(await slot.dispatch()).toEqual({
        statusCode: 200,
        body: JSON.stringify({
          authorization: "[redacted]",
          basic: "[redacted]",
          token: "[redacted]",
          encoded: "[redacted]",
          urlEncoded: "[redacted]",
          lowercaseEscapes: "[redacted]",
          partialEscapes: "[redacted]",
          decodedBasic: "[redacted]",
          public: "nonsecret response",
        }),
      });
    } finally {
      slot.release();
    }
    const uncertain = await backend.prepare(effect, s.context);
    try {
      await expect(uncertain.dispatch()).rejects.toEqual(new Error("delivery unknown"));
    } finally {
      uncertain.release();
    }
    expect(deliveries).toBe(2);
  } finally {
    await s.close();
  }
});

it("compressed credential echoes are withheld with truthful response settlement", async () => {
  const token = "host-secret+private";
  const s = await setup((req, res) => {
    expect(req.headers["accept-encoding"]).toBe("identity");
    res.writeHead(202, { "content-encoding": "gzip" });
    res.end(gzipSync(token));
  });
  try {
    const destination = s.store.setFromUser({
      ...s.input,
      credentialReference: "profile-token",
      returnCredentialedResponseBody: true,
    });
    const backend = new NetworkRequestBackend(
      s.store,
      async () => ({ Authorization: `Bearer ${token}` }),
      s.resolver,
    );
    const slot = await backend.prepare(
      { ...s.effect, destinationRevision: destination.revision },
      s.context,
    );
    try {
      expect(await slot.dispatch()).toEqual({
        statusCode: 202,
        body: "",
        bodyWithheld: "unsupported-content-encoding",
      });
    } finally {
      slot.release();
    }
  } finally {
    await s.close();
  }
});

it("credential echoes crossing the response cap cannot disclose a prefix", async () => {
  const token = "host-secret+private";
  const s = await setup((_req, res) => {
    res.end(`${"x".repeat(16380)}${token}`);
  });
  try {
    const destination = s.store.setFromUser({
      ...s.input,
      credentialReference: "profile-token",
      returnCredentialedResponseBody: true,
    });
    const backend = new NetworkRequestBackend(
      s.store,
      async () => ({ Authorization: `Bearer ${token}` }),
      s.resolver,
    );
    const slot = await backend.prepare(
      { ...s.effect, destinationRevision: destination.revision },
      s.context,
    );
    try {
      expect(await slot.dispatch()).toEqual({
        statusCode: 200,
        body: "",
        bodyWithheld: "response-body-limit",
      });
    } finally {
      slot.release();
    }
  } finally {
    await s.close();
  }
});

it("credential-bearing response bodies with JSON-escaped echoes are withheld by default", async () => {
  const token = "host-secret+private";
  const escaped = Array.from(
    token,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  ).join("");
  const s = await setup((req, res) => {
    expect(req.headers.authorization).toBe(`Bearer ${token}`);
    res.writeHead(202);
    res.end(`{"credential":"${escaped}"}`);
  });
  try {
    const destination = s.store.setFromUser({ ...s.input, credentialReference: "profile-token" });
    const backend = new NetworkRequestBackend(
      s.store,
      async () => ({ Authorization: `Bearer ${token}` }),
      s.resolver,
    );
    const slot = await backend.prepare(
      { ...s.effect, destinationRevision: destination.revision },
      s.context,
    );
    try {
      expect(await slot.dispatch()).toEqual({
        statusCode: 202,
        body: "",
        bodyWithheld: "credential-bearing response withheld",
      });
    } finally {
      slot.release();
    }
  } finally {
    await s.close();
  }
});

it("GET requires exact destination authority, pins private consent, refuses redirects and discloses bounded text", async () => {
  const received: string[] = [];
  const s = await setup((req, res) => {
    received.push(req.url ?? "");
    expect(req.method).toBe("GET");
    res.setHeader("content-type", "text/plain; charset=utf-8");
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "http://127.0.0.2/secret" });
      res.end("not followed");
    } else if (req.url === "/large") res.end("x".repeat(40000));
    else res.end("permitted");
  });
  const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
  const destination = s.store.setFromUser({ ...s.input, method: "GET" });
  const effect = {
    ...s.effect,
    method: "GET" as const,
    body: "",
    destinationRevision: destination.revision,
  };
  const dispatch = async (url: string, revision = destination.revision) => {
    const slot = await backend.prepare(
      { ...effect, url, destinationRevision: revision },
      s.context,
    );
    try {
      return await slot.dispatch();
    } finally {
      slot.release();
    }
  };
  try {
    await expect(dispatch(`${s.input.url}outside`)).rejects.toBeInstanceOf(EffectRefusal);
    expect(received).toEqual([]);
    expect(await dispatch(s.input.url)).toMatchObject({
      body: "permitted",
      contentType: "text/plain; charset=utf-8",
      truncated: false,
      sourceUrl: s.input.url,
    });
    const prefix = s.store.setFromUser({ ...s.input, method: "GET", urlPrefix: true });
    expect(await dispatch(`${s.input.url}redirect`, prefix.revision)).toMatchObject({
      statusCode: 302,
      body: "",
      bodyWithheld: expect.stringContaining("redirect refused"),
    });
    const large = await dispatch(`${s.input.url}large`, prefix.revision);
    expect(large).toMatchObject({ body: "x".repeat(16384), truncated: true });
    await expect(dispatch("http://other.test/", prefix.revision)).rejects.toBeInstanceOf(
      EffectRefusal,
    );
    const privateDenied = s.store.setFromUser({
      ...s.input,
      method: "GET",
      url: "https://private.test/",
      loopbackDevelopment: false,
      allowPrivateAddresses: false,
    });
    await expect(dispatch("https://private.test/", privateDenied.revision)).rejects.toBeInstanceOf(
      EffectRefusal,
    );
    expect(received).toEqual(["/", "/redirect", "/large"]);
    const credentialed = s.store.setFromUser({
      ...s.input,
      method: "GET",
      credentialReference: "token",
    });
    const credentialBackend = new NetworkRequestBackend(
      s.store,
      async () => ({ Authorization: "Bearer secret" }),
      s.resolver,
    );
    const slot = await credentialBackend.prepare(
      { ...effect, destinationRevision: credentialed.revision },
      s.context,
    );
    try {
      expect(await slot.dispatch()).toMatchObject({
        body: "",
        contentType: "",
        bodyWithheld: "credential-bearing response withheld",
      });
    } finally {
      slot.release();
    }
  } finally {
    await s.close();
  }
});

it("a folder prefix admits an encoded slash inside a segment and refuses every way out of the folder", async () => {
  const received: string[] = [];
  const s = await setup((req, res) => {
    received.push(req.url ?? "");
    res.end("ok");
  });
  const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
  const folder = s.store.setFromUser({
    ...s.input,
    method: "GET",
    url: `${s.input.url}api/v4/`,
    urlPrefix: true,
  });
  const dispatch = async (path: string) => {
    const slot = await backend.prepare(
      {
        ...s.effect,
        method: "GET",
        body: "",
        destinationId: folder.id,
        destinationRevision: folder.revision,
        url: `${s.input.url}${path}`,
      },
      s.context,
    );
    try {
      return await slot.dispatch();
    } finally {
      slot.release();
    }
  };
  try {
    for (const path of [
      "api/v4/projects/acme%2Fweb",
      "api/v4/projects/acme%2fweb/merge_requests",
      "api/v4/projects/a%20b%2Fc",
    ])
      expect(await dispatch(path)).toMatchObject({ body: "ok" });
    const refused = [
      "api/v4/projects/a%2F..%2F..%2Fadmin",
      "api/v4/projects/a%2f%2E%2E%2fadmin",
      "api/v4/..%2Fadmin",
      "api/v4/%2e%2e%2Fadmin",
      "api/v4/%2E%2E/admin",
      "api/v4/a/..%2f..%2fadmin",
      "api/v4/projects/a%252Fb",
      "api/v4/%25%32%65%25%32%65/admin",
      "api/v4/%252%45%252%45/admin",
      "api/v4/a/%25%32%66admin",
      "api/v4/..;/..;/admin",
      "api/v4/a%2F..;%2Fadmin",
      "api/v4/a%2F.;x%2Fadmin",
      "api/v4/projects/a%252fb",
      "api/v4/projects/a%255Cb",
      "api/v4/projects/a%5Cb",
      "api/v4/projects/a%5cb",
      "api/v4/projects/a%00b",
      "api/v4/projects/a%2F.%2Fb",
      "api/v4%2Fprojects",
      "api%2Fv4/projects",
      "api/v40/projects",
      "api/v4",
      "api/v4/projects/%E0%A4%A",
    ];
    for (const path of refused) {
      await expect(dispatch(path), path).rejects.toBeInstanceOf(EffectRefusal);
    }
    expect(received).toEqual([
      "/api/v4/projects/acme%2Fweb",
      "/api/v4/projects/acme%2fweb/merge_requests",
      "/api/v4/projects/a%20b%2Fc",
    ]);
  } finally {
    await s.close();
  }
});

it("GET closes a stalled response at its admitted deadline without retrying", async () => {
  let deliveries = 0;
  const received = gate();
  const s = await setup((_req, res) => {
    deliveries++;
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("partial");
    received.resolve();
  });
  const destination = s.store.setFromUser({ ...s.input, method: "GET" });
  const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const slot = await backend.prepare(
      { ...s.effect, method: "GET", body: "", destinationRevision: destination.revision },
      { ...s.context, deadline: performance.now() + 60_000 },
    );
    try {
      const result = slot.dispatch().catch((error: unknown) => error);
      await received.promise;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await result).toEqual(new Error("delivery unknown"));
      expect(deliveries).toBe(1);
    } finally {
      slot.release();
    }
  } finally {
    await s.close();
  }
});

it("a destination raises its own GET body cap, bounded by a hard maximum and by one host frame", async () => {
  const s = await setup((req, res) => {
    res.setHeader("content-type", "text/plain");
    // Control characters are the worst case for JSON escaping (six bytes each).
    res.end(
      req.url === "/controls"
        ? "\u0001".repeat(40000)
        : "x".repeat(req.url === "/huge" ? 60000 : 20000),
    );
  });
  const backend = new NetworkRequestBackend(
    s.store,
    s.credential,
    s.resolver,
    undefined,
    (origin, id) => (origin === "local" && id === "capped" ? 8192 : undefined),
  );
  const asPackage = (id: string) =>
    ({
      ...s.context,
      occurrence: { instance: { package: { origin: "local", id } } },
    }) as unknown as EffectBackendContext;
  const get = async (maxResponseBytes: number | undefined, path: string, id = "other") => {
    const destination = s.store.setFromUser({
      ...s.input,
      method: "GET",
      urlPrefix: true,
      ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
    });
    const slot = await backend.prepare(
      {
        ...s.effect,
        method: "GET",
        body: "",
        url: `${s.input.url}${path}`,
        destinationRevision: destination.revision,
      },
      asPackage(id),
    );
    try {
      return (await slot.dispatch()) as { body: string; truncated: boolean };
    } finally {
      slot.release();
    }
  };
  try {
    expect(await get(undefined, "x")).toMatchObject({ body: "x".repeat(16384), truncated: true });
    expect(await get(undefined, "huge")).toMatchObject({
      body: "x".repeat(16384),
      truncated: true,
    });
    expect(await get(4096, "x")).toMatchObject({ body: "x".repeat(4096), truncated: true });
    expect(await get(undefined, "x", "capped")).toMatchObject({
      body: "x".repeat(8192),
      truncated: true,
    });
    expect(await get(16384, "x", "capped")).toMatchObject({
      body: "x".repeat(16384),
      truncated: true,
    });
    expect(await get(32768, "x")).toMatchObject({ body: "x".repeat(20000), truncated: false });
    const escaped = await get(MAX_RESPONSE_BYTES, "controls");
    expect(escaped.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(escaped.body))).toBeLessThanOrEqual(56 * 1024);
    expect(escaped.body.length).toBeGreaterThan(1000);
    for (const bad of [0, 1023, MAX_RESPONSE_BYTES + 1, 4096.5])
      expect(() =>
        s.store.setFromUser({ ...s.input, method: "GET", maxResponseBytes: bad }),
      ).toThrow("invalid destination");
  } finally {
    await s.close();
  }
});

it("a stored token is sent as a token header and never comes back in the response", async () => {
  const seen: (string | undefined)[] = [];
  const s = await setup((req, res) => {
    seen.push(req.headers["authorization"]);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ echo: "secret-token-value", ok: true }));
  });
  try {
    const destination = s.store.setFromUser({
      ...s.input,
      method: "GET",
      credentialReference: "git-api",
      returnCredentialedResponseBody: true,
    });
    const backend = new NetworkRequestBackend(
      s.store,
      async () => ({ Authorization: "token secret-token-value" }),
      s.resolver,
    );
    const slot = await backend.prepare(
      { ...s.effect, method: "GET", body: "", destinationRevision: destination.revision },
      s.context,
    );
    try {
      expect(await slot.dispatch()).toMatchObject({
        body: '{"echo":"[redacted]","ok":true}',
      });
    } finally {
      slot.release();
    }
    expect(seen).toEqual(["token secret-token-value"]);
  } finally {
    await s.close();
  }
});

it("a PATCH destination at a folder prefix sends its body and returns the answer", async () => {
  const seen: {
    method: string | undefined;
    url: string | undefined;
    body: string;
    key: string | undefined;
  }[] = [];
  const s = await setup((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      seen.push({
        method: req.method,
        url: req.url,
        body,
        key: req.headers["x-api-key"] as string,
      });
      res.setHeader("content-type", "application/json");
      res.end('{"ok":true}');
    });
  });
  try {
    const destination = s.store.setFromUser({
      ...s.input,
      id: "edits",
      method: "PATCH",
      url: `${s.input.url}api/`,
      urlPrefix: true,
      credentialReference: "tracker",
      returnCredentialedResponseBody: true,
    });
    const backend = new NetworkRequestBackend(
      s.store,
      async () => ({ "X-API-Key": "tracker_api_secret" }),
      s.resolver,
    );
    const dispatch = async (method: "PATCH" | "POST", path: string) => {
      const slot = await backend.prepare(
        {
          ...s.effect,
          destinationId: destination.id,
          method,
          url: `${s.input.url}api/${path}`,
          body: '{"state":"x"}',
          destinationRevision: destination.revision,
        },
        s.context,
      );
      try {
        return await slot.dispatch();
      } finally {
        slot.release();
      }
    };
    expect(await dispatch("PATCH", "items/7/")).toMatchObject({
      statusCode: 200,
      body: '{"ok":true}',
    });
    expect(seen).toEqual([
      { method: "PATCH", url: "/api/items/7/", body: '{"state":"x"}', key: "tracker_api_secret" },
    ]);
    // The destination's method is part of its authority.
    await expect(dispatch("POST", "items/7/")).rejects.toBeInstanceOf(EffectRefusal);
    expect(seen).toHaveLength(1);
  } finally {
    await s.close();
  }
});

it("a DELETE with a JSON body is framed, so the server reads it", async () => {
  const bodies: string[] = [];
  const s = await setup((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      bodies.push(`${req.headers["content-length"]} ${raw}`);
      res.end("{}");
    });
  });
  try {
    const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
    const destination = s.store.setFromUser({ ...s.input, method: "DELETE", urlPrefix: true });
    const slot = await backend.prepare(
      {
        ...s.effect,
        method: "DELETE",
        body: '{"model":"llama3.2:3b"}',
        url: `${s.input.url}api/delete`,
        destinationRevision: destination.revision,
      },
      s.context,
    );
    try {
      await slot.dispatch();
    } finally {
      slot.release();
    }
    expect(bodies).toEqual(['23 {"model":"llama3.2:3b"}']);
  } finally {
    await s.close();
  }
});

it("PUT and DELETE destinations send their method, and responseHeaders reports safe headers and truncation", async () => {
  const seen: string[] = [];
  const s = await setup((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.setHeader("x-request-id", "r-1");
    res.setHeader("set-cookie", "session=secret");
    res.end(req.method === "PUT" ? "y".repeat(20000) : "{}");
  });
  try {
    const backend = new NetworkRequestBackend(s.store, s.credential, s.resolver);
    const send = async (method: "PUT" | "DELETE", extra: { responseHeaders?: true }) => {
      const destination = s.store.setFromUser({ ...s.input, method, urlPrefix: true });
      const slot = await backend.prepare(
        {
          ...s.effect,
          method,
          body: method === "PUT" ? "{}" : "",
          url: `${s.input.url}items/7`,
          destinationRevision: destination.revision,
          ...extra,
        },
        s.context,
      );
      try {
        return await slot.dispatch();
      } finally {
        slot.release();
      }
    };
    const plain = await send("DELETE", {});
    expect(plain).toEqual({ statusCode: 200, body: "{}" });
    const asked = (await send("PUT", { responseHeaders: true })) as {
      headers: Record<string, string>;
      truncated: boolean;
    };
    expect(asked.truncated).toBe(true);
    expect(asked.headers["x-request-id"]).toBe("r-1");
    expect(asked.headers["content-type"]).toBe("application/json");
    expect(Object.keys(asked.headers)).not.toContain("set-cookie");
    expect(seen).toEqual(["DELETE /items/7", "PUT /items/7"]);
  } finally {
    await s.close();
  }
});
