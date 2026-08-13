import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(fileURLToPath(new URL("./web/sw.js", import.meta.url)), "utf8");
const ORIGIN = "https://remote.example.test";
const SCOPE = `${ORIGIN}/sypi/`;

interface WorkerEvent {
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  readonly [key: string]: unknown;
}

interface WorkerClient {
  url: string;
  readonly focus: () => Promise<WorkerClient>;
  readonly navigate: (target: string) => Promise<WorkerClient>;
  readonly postMessage: (value: unknown) => void;
}

interface WorkerHarness {
  readonly listeners: ReadonlyMap<string, (event: WorkerEvent) => void>;
  readonly cacheNames: () => readonly string[];
  readonly cacheEntries: (name: string) => readonly string[];
  readonly clients: {
    readonly openWindow: ReturnType<typeof vi.fn>;
    readonly matchAll: ReturnType<typeof vi.fn>;
  };
  readonly registration: { active?: object; showNotification?: ReturnType<typeof vi.fn> };
  readonly skipWaiting: ReturnType<typeof vi.fn>;
  readonly fetch: ReturnType<typeof vi.fn>;
}

function notificationSpy(worker: WorkerHarness): ReturnType<typeof vi.fn> {
  const showNotification = worker.registration.showNotification;
  if (showNotification === undefined)
    throw new Error("notification support is required for this test");
  return showNotification;
}

function response(body: string): {
  readonly ok: true;
  readonly status: 200;
  readonly body: string;
  clone: () => unknown;
} {
  return { ok: true, status: 200, body, clone: () => response(body) };
}

function harness(initialCacheNames: readonly string[] = []): WorkerHarness {
  const listeners = new Map<string, (event: WorkerEvent) => void>();
  const entries = new Map<string, Map<string, unknown>>(
    initialCacheNames.map((name): [string, Map<string, unknown>] => [name, new Map()]),
  );
  const requestUrl = (request: unknown): string =>
    typeof request === "string"
      ? new URL(request, SCOPE).href
      : typeof request === "object" && request !== null && "url" in request
        ? String(request.url)
        : new URL(String(request), SCOPE).href;
  const openCache = (name: string) => {
    let values = entries.get(name);
    if (values === undefined) {
      values = new Map<string, unknown>();
      entries.set(name, values);
    }
    return {
      put: vi.fn<(request: unknown, value: unknown) => Promise<void>>(async (request, value) => {
        values?.set(requestUrl(request), value);
      }),
      match: vi.fn<(request: unknown) => Promise<unknown>>(async (request) =>
        values?.get(requestUrl(request)),
      ),
    };
  };
  const caches = {
    open: vi.fn<(name: string) => Promise<ReturnType<typeof openCache>>>(async (name) =>
      openCache(name),
    ),
    keys: vi.fn<() => Promise<string[]>>(async () => [...entries.keys()]),
    delete: vi.fn<(name: string) => Promise<boolean>>(async (name) => entries.delete(name)),
    match: vi.fn<(request: unknown) => Promise<unknown>>(async (request) => {
      const key = requestUrl(request);
      for (const values of entries.values()) {
        const found = values.get(key);
        if (found !== undefined) return found;
      }
      return undefined;
    }),
  };
  const skipWaiting = vi.fn<() => Promise<void>>(async () => undefined);
  const registration: {
    scope: string;
    active?: object;
    showNotification?: ReturnType<typeof vi.fn>;
  } = {
    scope: SCOPE,
    showNotification: vi.fn<() => Promise<void>>(async () => undefined),
  };
  if (initialCacheNames.length > 0) registration.active = {};
  const windowClient: WorkerClient = {
    url: SCOPE,
    focus: vi.fn<() => Promise<WorkerClient>>(async function focus() {
      return windowClient;
    }),
    navigate: vi.fn<(target: string) => Promise<WorkerClient>>(async (target) => {
      windowClient.url = target;
      return windowClient;
    }),
    postMessage: vi.fn<(value: unknown, targetOrigin?: string) => void>(),
  };
  const clients = {
    claim: vi.fn<() => Promise<void>>(async () => undefined),
    matchAll: vi.fn<() => Promise<readonly WorkerClient[]>>(async () => [windowClient]),
    openWindow: vi.fn<(target: string) => Promise<WorkerClient>>(async (target) => ({
      ...windowClient,
      url: target,
    })),
  };
  const fetch = vi.fn<() => Promise<ReturnType<typeof response>>>(async () => response("shell"));
  const self = {
    location: { origin: ORIGIN },
    registration,
    clients,
    skipWaiting,
    addEventListener: (type: string, listener: (event: WorkerEvent) => void): void => {
      listeners.set(type, listener);
    },
  };
  runInNewContext(SOURCE, { self, caches, fetch, URL, Promise });
  return {
    listeners,
    cacheNames: () => [...entries.keys()],
    cacheEntries: (name) => [...(entries.get(name)?.keys() ?? [])],
    clients,
    registration,
    skipWaiting,
    fetch,
  };
}

async function dispatch(
  harnessValue: WorkerHarness,
  type: string,
  fields: WorkerEvent,
): Promise<void> {
  const listener = harnessValue.listeners.get(type);
  if (listener === undefined) throw new Error(`missing worker listener: ${type}`);
  const pending: Promise<unknown>[] = [];
  listener({
    ...fields,
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  });
  await Promise.all(pending);
}

describe("remote service worker", () => {
  it("pre-caches the shell before activation and removes only old SyPi caches", async () => {
    const worker = harness();
    await dispatch(worker, "install", {});
    expect(worker.skipWaiting).toHaveBeenCalledOnce();
    expect(worker.cacheNames()).toContain("sypi-remote-2.0");

    await dispatch(worker, "activate", {});
    expect(worker.cacheNames()).toEqual(["sypi-remote-2.0"]);
    expect(worker.clients.matchAll).toHaveBeenCalledWith({
      type: "window",
      includeUncontrolled: true,
    });
    expect(worker.registration.showNotification).not.toHaveBeenCalled();
  });

  it("replaces the previous shell cache generation with current app assets", async () => {
    const worker = harness(["sypi-remote-0.6"]);
    await dispatch(worker, "install", {});
    expect(worker.skipWaiting).not.toHaveBeenCalled();
    const clients = (await worker.clients.matchAll.mock.results[0]
      ?.value) as readonly WorkerClient[];
    expect(clients[0]?.postMessage).toHaveBeenCalledWith({
      type: "sypi:sw-update-ready",
      cacheName: "sypi-remote-2.0",
    });
    await dispatch(worker, "activate", {});

    expect(worker.cacheNames()).toEqual(["sypi-remote-2.0"]);
    expect(worker.cacheEntries("sypi-remote-2.0")).toEqual(
      expect.arrayContaining([
        new URL("app.css", SCOPE).href,
        new URL("app.js", SCOPE).href,
        new URL("terminal.css", SCOPE).href,
        new URL("terminal-island.js", SCOPE).href,
        new URL("offline-queue.js", SCOPE).href,
        new URL("send-state.js", SCOPE).href,
        new URL("transcript-window.js", SCOPE).href,
        new URL("model-picker.js", SCOPE).href,
        new URL("install.js", SCOPE).href,
        new URL("push.js", SCOPE).href,
        new URL("error-copy.js", SCOPE).href,
        new URL("icon-192.png", SCOPE).href,
        new URL("icon-512.png", SCOPE).href,
      ]),
    );
  });

  it("requires an explicit update activation message", async () => {
    const worker = harness(["sypi-remote-0.6"]);
    await dispatch(worker, "message", { data: { type: "sypi:activate-update" } });
    expect(worker.skipWaiting).not.toHaveBeenCalled();
    await dispatch(worker, "message", {
      data: { type: "sypi:activate-update", confirmed: true },
    });
    expect(worker.skipWaiting).toHaveBeenCalledOnce();
  });

  it("does not intercept authenticated API or user-file requests", () => {
    const worker = harness();
    const respondWith = vi.fn<(promise: Promise<unknown>) => void>();
    const listener = worker.listeners.get("fetch");
    if (listener === undefined) throw new Error("missing fetch listener");
    listener({
      request: { method: "GET", url: `${SCOPE}api/file?path=.env`, mode: "same-origin" },
      respondWith,
    });
    listener({
      request: { method: "GET", url: `${SCOPE}files/private.txt`, mode: "same-origin" },
      respondWith,
    });
    listener({
      request: { method: "GET", url: `${SCOPE}?pair=private-ticket`, mode: "navigate" },
      respondWith,
    });
    listener({
      request: { method: "GET", url: `${SCOPE}index.html?cache-bust=1`, mode: "navigate" },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("keeps approval notifications generic and focuses the private PWA root", async () => {
    const worker = harness();
    const showNotification = notificationSpy(worker);
    await dispatch(worker, "push", {
      data: {
        text: () =>
          JSON.stringify({
            category: "approval",
            agentName: "Builder One",
            sessionName: "Session 1",
            title: "Approve private deployment",
            body: "token: secret /Users/alice/project",
            path: "./#project/files",
            cwd: "/Users/alice/project",
            prompt: "private prompt",
            output: "private output",
            deviceId: "private-device",
            pairing: "private-pairing",
            tag: "sypi:approval:builder-one:session-1",
            group: "sypi:approval:builder-one:session-1",
            quiet: true,
          }),
      },
    });
    expect(showNotification).toHaveBeenCalledWith(
      "SyPi needs approval",
      expect.objectContaining({
        body: "An agent needs your approval",
        silent: true,
        requireInteraction: true,
      }),
    );
    const options = showNotification.mock.calls[0]?.[1];
    expect(options).not.toHaveProperty("tag");
    expect(options).not.toHaveProperty("data");
    expect(JSON.stringify(options)).not.toMatch(
      /Builder|private|token|secret|alice|project|session|device|pairing|prompt|output|path|group/iu,
    );

    const close = vi.fn<() => void>();
    await dispatch(worker, "notificationclick", {
      action: "",
      notification: { close, data: { path: "./#project/files" } },
    });
    expect(close).toHaveBeenCalledOnce();
    expect(worker.clients.openWindow).not.toHaveBeenCalled();
    const clients = (await worker.clients.matchAll.mock.results[0]
      ?.value) as readonly WorkerClient[];
    expect(clients[0]?.navigate).toHaveBeenCalledWith(`${SCOPE}#work`);
  });

  it.each(["completion", "approval"] as const)(
    "shows each identical %s event without browser dedupe",
    async (category) => {
      const worker = harness();
      const showNotification = notificationSpy(worker);
      for (const body of ["first private output", "second private output"]) {
        await dispatch(worker, "push", {
          data: {
            text: () =>
              JSON.stringify({
                category,
                title: "Private title",
                body,
                path: "./#project/files",
                sessionId: "private-session",
                deviceId: "private-device",
                pairing: "private-pairing",
              }),
          },
        });
      }

      expect(showNotification).toHaveBeenCalledTimes(2);
      for (const [title, options] of showNotification.mock.calls) {
        expect(title).toBe(category === "completion" ? "SyPi finished" : "SyPi needs approval");
        expect(options).toMatchObject({
          body:
            category === "completion" ? "An agent finished a task" : "An agent needs your approval",
          requireInteraction: category === "approval",
        });
        expect(options).not.toHaveProperty("tag");
        expect(options).not.toHaveProperty("data");
        expect(JSON.stringify(options)).not.toMatch(
          /Private|first|second|output|path|session|device|pairing/iu,
        );
      }
    },
  );

  it("forwards a push to open clients when notification UI is unavailable", async () => {
    const worker = harness();
    worker.registration.showNotification = undefined;
    await dispatch(worker, "push", {
      data: {
        text: () =>
          JSON.stringify({
            category: "info",
            title: "private title",
            body: "private output",
            path: "./#private",
          }),
      },
    });
    const client = (await worker.clients.matchAll.mock.results[0]
      ?.value) as readonly WorkerClient[];
    expect(client[0]?.postMessage).toHaveBeenCalledWith({
      type: "sypi:push",
      payload: {
        title: "SyPi has an update",
        body: "An agent has an update",
        category: "info",
        quiet: false,
      },
    });
  });
});
