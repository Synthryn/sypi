/**
 * sypi-netpeek tests — the whole flow against an in-memory fake CDP
 * transport and a sample HAR, with no live browser. Covers: CDP request/event
 * correlation, attach→list→get→curl through the extension, HAR import, browser
 * detection, and (the security boundary) that cookies/auth headers/tokens are
 * redacted before they reach model context.
 */
import { describe, expect, it } from "vitest";
import { createHarness, type Harness, type ToolResultLike } from "../../../../test/harness.ts";
import { formatCurl, formatEntry, formatList, NetworkBuffer } from "./src/capture.ts";
import type { NetworkEntry } from "./src/capture.ts";
import { CdpClient } from "./src/cdp.ts";
import type { CdpEvent, CdpTransport, ResponseBody } from "./src/cdp.ts";
import { detectBrowsers, launchHelp } from "./src/browsers.ts";
import type { DetectDeps } from "./src/browsers.ts";
import { parseHar } from "./src/har.ts";
import { REDACTED, redactEntry } from "./src/redact.ts";
import { activate } from "./src/index.ts";
import type { NetpeekDeps } from "./src/index.ts";

// ── fake CDP transport ───────────────────────────────────────────────────────

interface FakeCdp {
  transport: CdpTransport;
  /** Push a CDP domain event to the client. */
  emit: (event: { method: string; params: Record<string, unknown> }) => void;
  /** Set the body the next Network.getResponseBody returns. */
  setBody: (body: ResponseBody) => void;
  /** Every request frame the client sent, decoded. */
  sent: Array<{ id?: number; method?: string; params?: unknown }>;
}

/**
 * In-memory CDP target: decodes each sent request, answers Network.* requests
 * synchronously through the same onMessage path a real socket uses, and can
 * push events on demand. No socket, no timers.
 */
function makeFakeCdp(): FakeCdp {
  let onMessage: ((frame: string) => void) | undefined;
  const sent: Array<{ id?: number; method?: string; params?: unknown }> = [];
  let responseBody: ResponseBody = { body: "", base64Encoded: false };
  const transport: CdpTransport = {
    send(frame: string): void {
      const msg = JSON.parse(frame) as { id?: number; method?: string; params?: unknown };
      sent.push(msg);
      if (typeof msg.id !== "number") return;
      const result = msg.method === "Network.getResponseBody" ? responseBody : {};
      onMessage?.(JSON.stringify({ id: msg.id, result }));
    },
    onMessage(listener: (frame: string) => void): void {
      onMessage = listener;
    },
    onClose(): void {},
    close(): void {},
  };
  return {
    transport,
    emit: (event): void => onMessage?.(JSON.stringify(event)),
    setBody: (body): void => {
      responseBody = body;
    },
    sent,
  };
}

// ── sample data ──────────────────────────────────────────────────────────────

const PAGE_TARGET = {
  id: "t1",
  type: "page",
  title: "Example",
  url: "https://example.com",
  webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/page/t1",
};

/** A request carrying a cookie, a bearer, and a token query param. */
function emitLoginRequest(fake: FakeCdp): void {
  fake.emit({
    method: "Network.requestWillBeSent",
    params: {
      requestId: "r1",
      request: {
        url: "https://api.example.com/users?token=SUPERSECRETTOKENVALUE",
        method: "POST",
        headers: {
          Cookie: "session=abc123def456",
          Authorization: "Bearer sk-ant-api03-REALLIVESECRET",
          "Content-Type": "application/json",
        },
        postData: '{"note":"hi"}',
      },
    },
  });
  fake.emit({
    method: "Network.responseReceived",
    params: {
      requestId: "r1",
      response: {
        status: 200,
        mimeType: "application/json",
        headers: { "Set-Cookie": "session=NEWSESSIONSECRET" },
      },
    },
  });
  fake.emit({
    method: "Network.loadingFinished",
    params: { requestId: "r1", encodedDataLength: 2048 },
  });
}

const SAMPLE_HAR = JSON.stringify({
  log: {
    entries: [
      {
        request: {
          method: "POST",
          url: "https://api.site.com/login",
          headers: [
            { name: "Cookie", value: "sid=HARSESSIONSECRET" },
            { name: "Content-Type", value: "application/json" },
          ],
          postData: { text: '{"user":"a"}' },
        },
        response: {
          status: 200,
          headers: [{ name: "Set-Cookie", value: "sid=HARNEWSECRET" }],
          content: { mimeType: "application/json", size: 42, text: '{"ok":true}' },
        },
      },
    ],
  },
});

function firstText(result: ToolResultLike): string {
  return result.content[0]?.text ?? "";
}

// ── CDP client ───────────────────────────────────────────────────────────────

describe("sypi-netpeek CdpClient", () => {
  it("enables the Network domain, dispatches events, and fetches a body", async () => {
    const fake = makeFakeCdp();
    const client = new CdpClient(fake.transport, { timeoutMs: 1000 });
    const events: CdpEvent[] = [];
    client.onEvent((event) => events.push(event));

    await client.enableNetwork();
    expect(fake.sent[0]?.method).toBe("Network.enable");

    fake.emit({
      method: "Network.requestWillBeSent",
      params: { requestId: "r1", request: { url: "https://x.test/", method: "GET", headers: {} } },
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.method).toBe("Network.requestWillBeSent");

    fake.setBody({ body: "hello", base64Encoded: false });
    const body = await client.getResponseBody("r1");
    expect(body.body).toBe("hello");
  });

  it("rejects a request when the browser returns a CDP error", async () => {
    let onMessage: ((frame: string) => void) | undefined;
    const transport: CdpTransport = {
      send(frame: string): void {
        const msg = JSON.parse(frame) as { id?: number };
        onMessage?.(JSON.stringify({ id: msg.id, error: { code: -32000, message: "no such id" } }));
      },
      onMessage: (l) => {
        onMessage = l;
      },
      onClose: () => {},
      close: () => {},
    };
    const client = new CdpClient(transport, { timeoutMs: 1000 });
    await expect(client.getResponseBody("gone")).rejects.toThrow("no such id");
  });
});

// ── capture buffer + formatters ──────────────────────────────────────────────

describe("sypi-netpeek NetworkBuffer", () => {
  it("folds request/response/finished events into one entry and lists it compactly", () => {
    const buffer = new NetworkBuffer();
    buffer.handle("c1", {
      method: "Network.requestWillBeSent",
      params: {
        requestId: "r1",
        request: { url: "https://api.example.com/v1/items?q=1", method: "GET", headers: {} },
      },
    });
    buffer.handle("c1", {
      method: "Network.responseReceived",
      params: {
        requestId: "r1",
        response: { status: 200, mimeType: "application/json", headers: {} },
      },
    });
    buffer.handle("c1", {
      method: "Network.loadingFinished",
      params: { requestId: "r1", encodedDataLength: 1536 },
    });

    const list = formatList(buffer.all(), {});
    expect(list).toContain("n1");
    expect(list).toContain("GET");
    expect(list).toContain("200");
    expect(list).toContain("api.example.com");
    expect(list).toContain("/v1/items?q=1");
    expect(list).toContain("2K"); // 1536 bytes
  });

  it("filters the list by method, host, and status", () => {
    const buffer = new NetworkBuffer();
    const add = (id: string, method: string, url: string, status: number): void => {
      buffer.handle("c1", {
        method: "Network.requestWillBeSent",
        params: { requestId: id, request: { url, method, headers: {} } },
      });
      buffer.handle("c1", {
        method: "Network.responseReceived",
        params: { requestId: id, response: { status, headers: {} } },
      });
    };
    add("r1", "GET", "https://a.com/x", 200);
    add("r2", "POST", "https://b.com/y", 404);

    expect(formatList(buffer.all(), { method: "post" })).toContain("b.com");
    expect(formatList(buffer.all(), { method: "post" })).not.toContain("a.com");
    expect(formatList(buffer.all(), { host: "a.com" })).toContain("a.com");
    expect(formatList(buffer.all(), { status: 404 })).toContain("b.com");
  });

  it("caps the buffer so a long session cannot grow without bound", () => {
    const buffer = new NetworkBuffer(3);
    for (let i = 0; i < 10; i += 1) {
      buffer.handle("c1", {
        method: "Network.requestWillBeSent",
        params: {
          requestId: `r${i}`,
          request: { url: `https://x/${i}`, method: "GET", headers: {} },
        },
      });
    }
    expect(buffer.size).toBe(3);
  });
});

// ── redaction (the security boundary) ────────────────────────────────────────

describe("sypi-netpeek redaction", () => {
  it("strips cookies, auth headers, and token query params by name", () => {
    const entry: NetworkEntry = {
      id: "n1",
      clientKey: "c1",
      requestId: "r1",
      method: "GET",
      url: "https://x.com/a?access_token=TOPSECRETQUERYTOKEN&page=2",
      host: "x.com",
      path: "/a?access_token=TOPSECRETQUERYTOKEN&page=2",
      requestHeaders: {
        Cookie: "sid=abc123",
        Authorization: "Bearer live-token",
        "X-Api-Key": "keyvalue123",
        Accept: "application/json",
      },
      responseHeaders: { "Set-Cookie": "sid=def456" },
    };
    const safe = redactEntry(entry);
    expect(safe.requestHeaders["Cookie"]).toBe(REDACTED);
    expect(safe.requestHeaders["Authorization"]).toBe(REDACTED);
    expect(safe.requestHeaders["X-Api-Key"]).toBe(REDACTED);
    expect(safe.requestHeaders["Accept"]).toBe("application/json"); // non-sensitive untouched
    expect(safe.responseHeaders["Set-Cookie"]).toBe(REDACTED);
    expect(safe.url).not.toContain("TOPSECRETQUERYTOKEN");
    expect(safe.url).toContain("page=2"); // non-sensitive query kept
  });

  it("strips url userinfo so user:password@host cannot leak to the model", () => {
    const entry: NetworkEntry = {
      id: "n1",
      clientKey: "c1",
      requestId: "r1",
      method: "GET",
      url: "https://user:secret@host/path",
      host: "host",
      path: "/path",
      requestHeaders: {},
      responseHeaders: {},
    };
    const safe = redactEntry(entry);
    expect(safe.url.startsWith("https://host/")).toBe(true);
    expect(safe.url).not.toContain("user:");
    expect(safe.url).not.toContain("secret");
  });

  it("masks a provider token embedded in a body via core's maskContent", () => {
    const entry: NetworkEntry = {
      id: "n1",
      clientKey: "c1",
      requestId: "r1",
      method: "POST",
      url: "https://x.com/a",
      host: "x.com",
      path: "/a",
      requestHeaders: {},
      responseHeaders: {},
      responseBody: "token=eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF",
    };
    const safe = redactEntry(entry);
    expect(safe.responseBody).not.toContain("eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF");
  });

  it("emits a cURL with credentials redacted but structure intact", () => {
    const entry: NetworkEntry = {
      id: "n1",
      clientKey: "c1",
      requestId: "r1",
      method: "POST",
      url: "https://api.example.com/login",
      host: "api.example.com",
      path: "/login",
      requestHeaders: { Cookie: "session=abc123def", "Content-Type": "application/json" },
      responseHeaders: {},
      requestBody: '{"note":"hi"}',
    };
    const curl = formatCurl(entry);
    expect(curl.startsWith("curl")).toBe(true);
    expect(curl).toContain("-X POST");
    expect(curl).toContain("https://api.example.com/login");
    expect(curl).toContain(`-H 'Cookie: ${REDACTED}'`);
    expect(curl).toContain("-H 'Content-Type: application/json'");
    expect(curl).toContain(`--data-raw '{"note":"hi"}'`);
    expect(curl).not.toContain("abc123def");
  });
});

// ── HAR parsing ──────────────────────────────────────────────────────────────

describe("sypi-netpeek HAR import", () => {
  it("parses a DevTools HAR export into entries", () => {
    const buffer = new NetworkBuffer();
    const { entries, error } = parseHar(SAMPLE_HAR, () => buffer.nextId());
    expect(error).toBeUndefined();
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry?.method).toBe("POST");
    expect(entry?.host).toBe("api.site.com");
    expect(entry?.responseBody).toBe('{"ok":true}');
    // Sensitive header survives to the entry raw; redaction happens on format.
    expect(formatEntry(entry as NetworkEntry, undefined)).not.toContain("HARSESSIONSECRET");
  });

  it("returns a friendly error for non-HAR input", () => {
    const buffer = new NetworkBuffer();
    expect(parseHar("not json", () => buffer.nextId()).error).toContain("not valid JSON");
    expect(parseHar('{"foo":1}', () => buffer.nextId()).error).toContain("log.entries");
  });
});

// ── browser detection ────────────────────────────────────────────────────────

describe("sypi-netpeek browser detection", () => {
  it("detects a macOS .app bundle and builds an `open -a` launch hint", () => {
    const deps: DetectDeps = {
      platform: "darwin",
      exists: (p) => p === "/Applications/Google Chrome.app",
      onPath: () => false,
    };
    const found = detectBrowsers(deps, 9222);
    expect(found.map((b) => b.name)).toContain("Google Chrome");
    const chrome = found.find((b) => b.name === "Google Chrome");
    expect(chrome?.launchHint).toBe('open -a "Google Chrome" --args --remote-debugging-port=9222');
  });

  it("detects a Linux binary on PATH (not hardcoding any one browser)", () => {
    const deps: DetectDeps = {
      platform: "linux",
      exists: () => false,
      onPath: (bin) => bin === "chromium",
    };
    const found = detectBrowsers(deps);
    expect(found.map((b) => b.name)).toEqual(["Chromium"]);
    expect(found[0]?.launchHint).toBe("chromium --remote-debugging-port=9222");
  });

  it("launchHelp lists detected browsers or a per-OS fallback, always with the HAR escape hatch", () => {
    const generic = launchHelp([], 9222);
    expect(generic).toContain("no browser answered");
    expect(generic).toContain("Export HAR");
    const specific = launchHelp([
      { name: "Brave", launchHint: "brave --remote-debugging-port=9222" },
    ]);
    expect(specific).toContain("brave --remote-debugging-port=9222");
  });
});

// ── extension end-to-end ─────────────────────────────────────────────────────

function baseDeps(fake: FakeCdp, overrides?: Partial<NetpeekDeps>): NetpeekDeps {
  return {
    connect: () => fake.transport,
    fetchImpl: async () =>
      new Response(JSON.stringify([PAGE_TARGET]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    detect: () => [],
    readFile: () => SAMPLE_HAR,
    timeoutMs: 1000,
    ...overrides,
  };
}

describe("sypi-netpeek extension", () => {
  it("attach → list → get → curl, with every credential redacted", async () => {
    const h: Harness = createHarness();
    const fake = makeFakeCdp();
    activate(h.pi, baseDeps(fake));

    const attach = await h.callTool("netpeek", { op: "attach" });
    expect(firstText(attach)).toContain("attached to 1 page target");
    expect(fake.sent[0]?.method).toBe("Network.enable");

    emitLoginRequest(fake);

    const list = await h.callTool("netpeek", { op: "list" });
    expect(firstText(list)).toContain("n1");
    expect(firstText(list)).toContain("POST");
    expect(firstText(list)).toContain("200");
    expect(firstText(list)).toContain("api.example.com");
    // Even the compact table must not leak a token in the URL query.
    expect(firstText(list)).not.toContain("SUPERSECRETTOKENVALUE");

    fake.setBody({ body: '{"ok":true}', base64Encoded: false });
    const get = await h.callTool("netpeek", { op: "get", id: "n1" });
    const body = firstText(get);
    expect(body).toContain("POST https://api.example.com/users");
    expect(body).toContain('{"ok":true}'); // response body fetched
    expect(body).toContain(`Cookie: ${REDACTED}`);
    expect(body).toContain(`Authorization: ${REDACTED}`);
    expect(body).not.toContain("abc123def456");
    expect(body).not.toContain("sk-ant-api03-REALLIVESECRET");
    expect(body).not.toContain("SUPERSECRETTOKENVALUE");
    expect(body).not.toContain("NEWSESSIONSECRET");

    const curl = await h.callTool("netpeek", { op: "curl", id: "n1" });
    expect(firstText(curl)).toContain("curl");
    expect(firstText(curl)).toContain("-X POST");
    expect(firstText(curl)).not.toContain("abc123def456");
  });

  it("decodes a base64 body and flags binary payloads", async () => {
    const h = createHarness();
    const fake = makeFakeCdp();
    activate(h.pi, baseDeps(fake));
    await h.callTool("netpeek", { op: "attach" });
    fake.emit({
      method: "Network.requestWillBeSent",
      params: { requestId: "r1", request: { url: "https://x/img", method: "GET", headers: {} } },
    });
    fake.setBody({ body: Buffer.from([0, 1, 2, 3]).toString("base64"), base64Encoded: true });
    const get = await h.callTool("netpeek", { op: "get", id: "n1" });
    expect(firstText(get)).toContain("binary body");
  });

  it("imports a HAR with no live browser and redacts on read", async () => {
    const h = createHarness();
    const fake = makeFakeCdp();
    activate(h.pi, baseDeps(fake));

    const imported = await h.callTool("netpeek", { op: "har", file: "export.har" });
    expect(firstText(imported)).toContain("imported 1 request");

    const list = await h.callTool("netpeek", { op: "list" });
    expect(firstText(list)).toContain("api.site.com");

    const get = await h.callTool("netpeek", { op: "get", id: "n1" });
    expect(firstText(get)).not.toContain("HARSESSIONSECRET");
    expect(firstText(get)).not.toContain("HARNEWSECRET");
    expect(firstText(get)).toContain(REDACTED);
    expect(firstText(get)).toContain('{"ok":true}');

    const curl = await h.callTool("netpeek", { op: "curl", id: "n1" });
    expect(firstText(curl)).toContain("-X POST");
    expect(firstText(curl)).toContain("--data-raw");
  });

  it("honors netpeek.listLimit from the profile, with an explicit limit still winning", async () => {
    const h = createHarness();
    h.scopedSettings.set("netpeek", { listLimit: 1 });
    const fake = makeFakeCdp();
    activate(h.pi, baseDeps(fake));
    await h.callTool("netpeek", { op: "attach" });
    for (const id of ["r1", "r2"]) {
      fake.emit({
        method: "Network.requestWillBeSent",
        params: { requestId: id, request: { url: `https://x/${id}`, method: "GET", headers: {} } },
      });
    }
    const list = await h.callTool("netpeek", { op: "list" });
    expect(firstText(list)).toContain("1 of 2 request(s)");
    const all = await h.callTool("netpeek", { op: "list", limit: 10 });
    expect(firstText(all)).toContain("2 of 2 request(s)");
  });

  it("uses a changed netpeek.listLimit without reloading the extension", async () => {
    const h = createHarness();
    h.scopedSettings.set("netpeek", { listLimit: 1 });
    const fake = makeFakeCdp();
    activate(h.pi, baseDeps(fake));
    await h.callTool("netpeek", { op: "attach" });
    for (const id of ["r1", "r2"]) {
      fake.emit({
        method: "Network.requestWillBeSent",
        params: { requestId: id, request: { url: `https://x/${id}`, method: "GET", headers: {} } },
      });
    }
    expect(firstText(await h.callTool("netpeek", { op: "list" }))).toContain("1 of 2 request(s)");

    h.scopedSettings.set("netpeek", { listLimit: 2 });
    expect(firstText(await h.callTool("netpeek", { op: "list" }))).toContain("2 of 2 request(s)");
  });

  it("turns a refused connection into a launch hint", async () => {
    const h = createHarness();
    const fake = makeFakeCdp();
    activate(
      h.pi,
      baseDeps(fake, {
        fetchImpl: async () => {
          throw new Error("ECONNREFUSED");
        },
        detect: () => [
          {
            name: "Google Chrome",
            launchHint: 'open -a "Google Chrome" --args --remote-debugging-port=9222',
          },
        ],
      }),
    );
    const attach = await h.callTool("netpeek", { op: "attach" });
    expect(attach.isError).toBe(true);
    expect(firstText(attach)).toContain("Google Chrome");
    expect(firstText(attach)).toContain("Export HAR");
  });

  it("reports a clear error for get/curl with an unknown id", async () => {
    const h = createHarness();
    const fake = makeFakeCdp();
    activate(h.pi, baseDeps(fake));
    const get = await h.callTool("netpeek", { op: "get", id: "n999" });
    expect(get.isError).toBe(true);
    expect(firstText(get)).toContain("no request with id");
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    const fake = makeFakeCdp();
    await expect(Promise.resolve(activate(h.pi, baseDeps(fake)))).resolves.toBeUndefined();
    expect([...h.tools.keys()]).toEqual(["netpeek"]);
  });
});
