const CACHE_PREFIX = "sypi-remote-";
const CACHE = "sypi-remote-1.3";
const SHELL = [
  "./",
  "index.html",
  "app.css",
  "app.js",
  "offline-queue.js",
  "send-state.js",
  "session-state.js",
  "session-picker.js",
  "transcript-window.js",
  "extensions.css",
  "extensions.js",
  "content.css",
  "content.js",
  "diff.css",
  "diff.js",
  "actions.css",
  "actions.js",
  "preferences.css",
  "preferences.js",
  "push.js",
  "upload.css",
  "upload.js",
  "runs.css",
  "runs.js",
  "onboarding.css",
  "onboarding.js",
  "install.js",
  "icon-192.png",
  "icon-512.png",
  "icon.svg",
  "manifest.webmanifest",
];
const DEFAULT_PATH = "./#work";
const DEFAULT_PAYLOAD = {
  title: "SyPi",
  body: "An agent needs your attention",
  category: "completion",
  path: DEFAULT_PATH,
  quiet: false,
};
const DEFAULT_BODIES = {
  completion: "An agent finished a task",
  approval: "An agent needs your approval",
  error: "An agent encountered an error",
};
const DEFAULT_TITLES = {
  completion: "SyPi finished",
  approval: "SyPi needs approval",
  error: "SyPi encountered an error",
};
let quietMode = false;

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function compact(value, limit) {
  return String(value ?? "")
    .split("")
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code > 31 && code !== 127;
    })
    .join("")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, limit);
}

function safeBody(value, fallback) {
  let body = compact(value, 180);
  if (body === "") return fallback;
  body = body
    .replace(
      /\b(authorization|bearer|password|passphrase|secret|token|api[_ -]?key|private key)\s*[:=]\s*\S+/giu,
      "$1: [redacted]",
    )
    .replace(/\bhttps?:\/\/\S+/giu, "[link]")
    .replace(/(?:\/Users\/|\/home\/|\/private\/|[A-Za-z]:\\)[^\s"'`]+/gu, "[path]");
  return body === "" ? fallback : body;
}

function safePart(value, fallback) {
  const part = compact(value, 32)
    .toLocaleLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return part === "" ? fallback : part;
}

function inferredAgent(title) {
  return title?.match(/^(.+?)\s+needs?\s+you$/iu)?.[1];
}

function categoryFor(payload) {
  if (
    payload.category === "completion" ||
    payload.category === "approval" ||
    payload.category === "error"
  )
    return payload.category;
  const hint = `${payload.title ?? ""} ${payload.tag ?? ""}`;
  if (/approval|permission|needs? you|confirm|allow|input/iu.test(hint)) return "approval";
  if (/error|failed|failure|blocked|unable/iu.test(hint)) return "error";
  return "completion";
}

function internalPath(value) {
  const path = typeof value === "string" ? value.trim() : "";
  if (!path.startsWith("#") && !path.startsWith("./#")) return DEFAULT_PATH;
  const hash = path.startsWith("#") ? path.slice(1) : path.slice(3);
  return /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/iu.test(hash)
    ? path.startsWith("#")
      ? `./${path}`
      : path
    : DEFAULT_PATH;
}

function normalizePayload(value) {
  const payload = record(value);
  const category = categoryFor(payload);
  const agent = safePart(
    payload.agentId ?? payload.agentName ?? inferredAgent(payload.title),
    "all",
  );
  const session = safePart(payload.sessionId ?? payload.sessionName, "default");
  const group = `sypi:${category}:${agent}:${session}`;
  return {
    title: safeBody(payload.title, DEFAULT_TITLES[category] ?? DEFAULT_PAYLOAD.title),
    body: safeBody(payload.body, DEFAULT_BODIES[category] ?? DEFAULT_PAYLOAD.body),
    category,
    path: internalPath(payload.path),
    tag: group,
    group,
    quiet: quietMode || payload.quiet === true,
  };
}

function shellUrl(resource) {
  return new URL(resource, self.registration.scope).href;
}

function postToClient(client, message) {
  // ServiceWorker Client.postMessage accepts a message and transfer options, not a target origin.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the service-worker API has no targetOrigin overload
  client.postMessage(message);
}

async function precacheShell() {
  const cache = await caches.open(CACHE);
  await Promise.all(
    SHELL.map(async (resource) => {
      const url = shellUrl(resource);
      const response = await fetch(url, { cache: "reload" });
      if (!response.ok) throw new Error(`shell asset unavailable: ${resource}`);
      await cache.put(url, response);
    }),
  );
}

async function activateVersion() {
  const keys = await caches.keys();
  await Promise.all(
    keys
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE)
      .map((key) => caches.delete(key)),
  );
  await self.clients.claim();
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  await Promise.all(
    clients.map((client) => postToClient(client, { type: "sypi:sw-updated", cacheName: CACHE })),
  );
}

async function tellClients(message) {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  await Promise.all(clients.map((client) => postToClient(client, message)));
}

function protectedRequest(request, url) {
  if (request.method !== "GET" || url.origin !== self.location.origin) return true;
  if (url.search !== "" || url.hash !== "") return true;
  const scope = new URL(self.registration.scope);
  const path = url.pathname.slice(scope.pathname.length - 1);
  return /^\/(?:api|file|files)(?:\/|$)/iu.test(path);
}

async function cacheResponse(request, response) {
  if (!response.ok) return;
  const cache = await caches.open(CACHE);
  await cache.put(request, response.clone());
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    if (response.ok) void cacheResponse(request, response).catch(() => undefined);
    if (response.status === 404 && request.mode === "navigate")
      return (await caches.match(shellUrl("index.html"))) ?? response;
    return response;
  } catch {
    return (
      (await caches.match(request)) ??
      (await caches.match(shellUrl("index.html"))) ??
      new Response("SyPi is offline", { status: 503, headers: { "content-type": "text/plain" } })
    );
  }
}

async function sendToClients(payload) {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  await Promise.all(clients.map((client) => postToClient(client, { type: "sypi:push", payload })));
}

function readPushPayload(event) {
  const text = event.data?.text?.();
  if (typeof text !== "string" || text === "") return {};
  try {
    return record(JSON.parse(text));
  } catch {
    return { body: text };
  }
}

function notificationTarget(path) {
  const scope = new URL(self.registration.scope);
  const target = new URL(path, scope);
  if (
    target.origin !== scope.origin ||
    !target.pathname.startsWith(scope.pathname) ||
    /^\/(?:api|file|files)(?:\/|$)/iu.test(target.pathname.slice(scope.pathname.length - 1)) ||
    target.search !== ""
  )
    return new URL(DEFAULT_PATH, scope).href;
  return target.href;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    precacheShell().then(async () => {
      if (!self.registration.active) {
        return self.skipWaiting();
      }
      return tellClients({ type: "sypi:sw-update-ready", cacheName: CACHE });
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(activateVersion());
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "sypi:set-quiet") quietMode = event.data.enabled === true;
  if (event.data?.type === "sypi:activate-update" && event.data.confirmed === true) {
    event.waitUntil?.(self.skipWaiting());
  }
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.endsWith("/sw.js") || protectedRequest(event.request, url)) return;
  event.respondWith(networkFirst(event.request));
});

self.addEventListener("push", (event) => {
  const payload = normalizePayload(readPushPayload(event));
  const show = self.registration.showNotification;
  event.waitUntil(
    typeof show === "function"
      ? show
          .call(self.registration, payload.title, {
            body: payload.body,
            icon: "icon.svg",
            badge: "icon.svg",
            tag: payload.tag,
            renotify: false,
            requireInteraction: payload.category === "approval",
            silent: payload.quiet,
            data: { path: payload.path, category: payload.category, group: payload.group },
          })
          .catch(() => sendToClients(payload))
      : sendToClients(payload),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.action === "dismiss") return;
  const target = notificationTarget(event.notification.data?.path ?? DEFAULT_PATH);
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {
      const scope = new URL(self.registration.scope);
      const existing = clients.find((client) => {
        const url = new URL(client.url);
        return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
      });
      if (existing) {
        await existing.focus();
        if (existing.url !== target && typeof existing.navigate === "function") {
          try {
            await existing.navigate(target);
          } catch {
            return self.clients.openWindow(target);
          }
        }
        return existing;
      }
      return self.clients.openWindow(target);
    }),
  );
});
