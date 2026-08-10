const NAV = [
  ["work", "Work", "M4 6.5h16M4 12h16M4 17.5h10"],
  ["runs", "Runs", "M5 5.5h14v13H5z M8 9h8M8 12h5M8 15h3"],
  ["project", "Project", "M4 7.5h6l1.8 2H20v9H4z"],
  ["more", "More", "M6 12h.01M12 12h.01M18 12h.01"],
];

const PROJECT_TABS = [
  ["changes", "Changes"],
  ["files", "Files"],
  ["artifacts", "Output"],
  ["terminal", "Shell"],
];

const TRANSCRIPT_WINDOW_SIZE = 160;

const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_DATA = 1_400_000;
const MAX_IMAGE_BYTES = 1_000_000;
const MAX_IMAGE_EDGE = 1_920;
const TERMINAL_KEYS = [
  { id: "escape", label: "Esc", name: "Escape", text: "\u001b" },
  { id: "tab", label: "Tab", name: "Tab", text: "\t" },
  { id: "left", label: "←", name: "Left arrow", text: "\u001b[D" },
  { id: "up", label: "↑", name: "Up arrow", text: "\u001b[A" },
  { id: "down", label: "↓", name: "Down arrow", text: "\u001b[B" },
  { id: "right", label: "→", name: "Right arrow", text: "\u001b[C" },
  { id: "enter", label: "Enter", name: "Enter", text: "\r" },
  { id: "interrupt", label: "Ctrl-C", name: "Control C", text: "\u0003" },
  { id: "home", label: "Home", name: "Home", text: "\u001b[H", secondary: true },
  { id: "end", label: "End", name: "End", text: "\u001b[F", secondary: true },
  { id: "page-up", label: "PgUp", name: "Page up", text: "\u001b[5~", secondary: true },
  { id: "page-down", label: "PgDn", name: "Page down", text: "\u001b[6~", secondary: true },
  { id: "delete", label: "Del", name: "Delete", text: "\u001b[3~", secondary: true },
  { id: "backspace", label: "Bksp", name: "Backspace", text: "\u007f", secondary: true },
  { id: "eof", label: "Ctrl-D", name: "Control D", text: "\u0004", secondary: true },
  { id: "suspend", label: "Ctrl-Z", name: "Control Z", text: "\u001a", secondary: true },
  { id: "clear", label: "Ctrl-L", name: "Control L", text: "\u000c", secondary: true },
  { id: "line-start", label: "Ctrl-A", name: "Control A", text: "\u0001", secondary: true },
  { id: "line-end", label: "Ctrl-E", name: "Control E", text: "\u0005", secondary: true },
  { id: "word-delete", label: "Ctrl-W", name: "Control W", text: "\u0017", secondary: true },
  { id: "erase-start", label: "Ctrl-U", name: "Control U", text: "\u0015", secondary: true },
  { id: "erase-end", label: "Ctrl-K", name: "Control K", text: "\u000b", secondary: true },
];

const state = {
  identity: undefined,
  snapshot: undefined,
  route: "work",
  projectTab: "changes",
  connected: false,
  eventRevision: 0,
  installPrompt: undefined,
  selectedArtifact: 0,
  artifactMode: "render",
  filePath: "",
  selectedFile: undefined,
  terminalId: undefined,
  terminalPty: false,
  terminalText: "",
  terminalWriteChain: Promise.resolve(),
  composerDraft: "",
  attachments: [],
  workView: undefined,
  messageRenderCache: new Map(),
  transcriptSignature: "",
  renderedSessionId: undefined,
  loadedEntries: [],
  entryWindowStart: 0,
  entryWindowTotal: 0,
  transcriptWindowStart: undefined,
  transcriptFollowBottom: true,
  transcriptRestore: undefined,
  entriesLoading: false,
  refreshPromise: undefined,
  refreshQueued: false,
  pairingInFlight: false,
  refreshTimer: undefined,
};

const elements = {
  app: document.querySelector("#app"),
  pairing: document.querySelector("#pairing"),
  unpaired: document.querySelector("#unpaired"),
  pairForm: document.querySelector("#pair-form"),
  pairStatus: document.querySelector("#pair-status"),
  pairButton: document.querySelector("#pair-button"),
  pairError: document.querySelector("#pair-error"),
  deviceName: document.querySelector("#device-name"),
  desktopNav: document.querySelector("#desktop-nav"),
  mobileNav: document.querySelector("#mobile-nav"),
  content: document.querySelector("#content"),
  connectionDot: document.querySelector("#connection-dot"),
  connectionLabel: document.querySelector("#connection-label"),
  workspaceName: document.querySelector("#workspace-name"),
  sessionName: document.querySelector("#session-name"),
  sessionButton: document.querySelector("#session-button"),
  sessionDialog: document.querySelector("#session-dialog"),
  sessionList: document.querySelector("#session-list"),
  newSession: document.querySelector("#new-session"),
  notifyButton: document.querySelector("#notify-button"),
  installButton: document.querySelector("#install-button"),
  toasts: document.querySelector("#toast-region"),
};

function openDatabase() {
  return new Promise((resolve, reject) => {
    const databaseRequest = indexedDB.open("sypi-remote", 1);
    databaseRequest.addEventListener("upgradeneeded", () => {
      const database = databaseRequest.result;
      if (!database.objectStoreNames.contains("state")) database.createObjectStore("state");
      if (!database.objectStoreNames.contains("queue")) {
        database.createObjectStore("queue", { keyPath: "id", autoIncrement: true });
      }
    });
    databaseRequest.addEventListener("success", () => resolve(databaseRequest.result));
    databaseRequest.addEventListener("error", () => reject(databaseRequest.error));
  });
}

async function databaseGet(storeName, key) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, "readonly");
    const storeRequest = transaction.objectStore(storeName).get(key);
    storeRequest.addEventListener("success", () => resolve(storeRequest.result));
    storeRequest.addEventListener("error", () => reject(storeRequest.error));
  });
}

async function databasePut(storeName, value, key) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, "readwrite");
    const storeRequest =
      key === undefined
        ? transaction.objectStore(storeName).put(value)
        : transaction.objectStore(storeName).put(value, key);
    storeRequest.addEventListener("success", () => resolve(storeRequest.result));
    storeRequest.addEventListener("error", () => reject(storeRequest.error));
  });
}

async function databaseDelete(storeName, key) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, "readwrite");
    const storeRequest = transaction.objectStore(storeName).delete(key);
    storeRequest.addEventListener("success", () => resolve());
    storeRequest.addEventListener("error", () => reject(storeRequest.error));
  });
}

async function databaseAll(storeName) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, "readonly");
    const storeRequest = transaction.objectStore(storeName).getAll();
    storeRequest.addEventListener("success", () => resolve(storeRequest.result));
    storeRequest.addEventListener("error", () => reject(storeRequest.error));
  });
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function randomToken() {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));
}

function apiUrl(path) {
  return new URL(path.replace(/^\//, ""), document.baseURI);
}

function signedRoutePath(url) {
  const pathname =
    url.pathname === "/sypi" || url.pathname === "/sypi/"
      ? "/"
      : url.pathname.startsWith("/sypi/")
        ? url.pathname.slice("/sypi".length)
        : url.pathname;
  return `${pathname}${url.search}`;
}

async function signedHeaders(method, url, bodyText) {
  const timestamp = String(Date.now());
  const nonce = randomToken();
  const bodyBytes = new TextEncoder().encode(bodyText);
  const digest = await crypto.subtle.digest("SHA-256", bodyBytes);
  const canonical = `${method}\n${signedRoutePath(url)}\n${timestamp}\n${nonce}\n${bytesToBase64Url(digest)}`;
  const key = await crypto.subtle.importKey(
    "jwk",
    state.identity.privateKey,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(canonical),
  );
  return {
    "content-type": "application/json",
    "x-sypi-device": state.identity.device.id,
    "x-sypi-timestamp": timestamp,
    "x-sypi-nonce": nonce,
    "x-sypi-signature": bytesToBase64Url(signature),
  };
}

async function request(path, options = {}) {
  if (!state.identity) throw new Error("device is not paired");
  const method = options.method ?? "GET";
  const bodyText = options.body === undefined ? "" : JSON.stringify(options.body);
  const url = apiUrl(path);
  const headers = await signedHeaders(method, url, bodyText);
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: bodyText === "" ? undefined : bodyText,
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error ?? `request failed (${response.status})`);
    return payload;
  } catch (error) {
    if (options.queue === true && !navigator.onLine) {
      await databasePut("queue", { path, method, body: options.body, createdAt: Date.now() });
      toast("Saved offline; SyPi will revalidate it when this device reconnects");
      return { queued: true };
    }
    throw error;
  }
}

async function flushQueue() {
  const queued = await databaseAll("queue");
  for (const item of queued) {
    try {
      await request(item.path, { method: item.method, body: item.body });
      await databaseDelete("queue", item.id);
    } catch {
      break;
    }
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function inlineMarkdown(value) {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noreferrer">$1</a>',
    );
}

function markdown(value) {
  const lines = String(value).replaceAll("\r\n", "\n").split("\n");
  const output = [];
  let inCode = false;
  let code = [];
  let list = undefined;
  const closeList = () => {
    if (list) output.push(`</${list}>`);
    list = undefined;
  };
  for (const line of lines) {
    if (line.startsWith("```")) {
      closeList();
      if (inCode) {
        output.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
        code = [];
      }
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length;
      output.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    if (bullet) {
      if (list !== "ul") {
        closeList();
        list = "ul";
        output.push("<ul>");
      }
      output.push(`<li>${inlineMarkdown(bullet[1])}</li>`);
      continue;
    }
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (ordered) {
      if (list !== "ol") {
        closeList();
        list = "ol";
        output.push("<ol>");
      }
      output.push(`<li>${inlineMarkdown(ordered[1])}</li>`);
      continue;
    }
    closeList();
    if (line.startsWith("> "))
      output.push(`<blockquote>${inlineMarkdown(line.slice(2))}</blockquote>`);
    else if (line.trim() === "") output.push("");
    else output.push(`<p>${inlineMarkdown(line)}</p>`);
  }
  closeList();
  if (code.length > 0) output.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  return output.join("\n");
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

function messages() {
  return (state.snapshot?.session?.entries ?? [])
    .filter((entry) => entry.type === "message" && entry.message)
    .map((entry) => ({
      ...entry,
      role: entry.message.role ?? "assistant",
      text: contentText(entry.message.content),
    }));
}

function artifacts() {
  const rows = messages()
    .filter((message) => message.role === "assistant" && message.text.trim() !== "")
    .map((message) => ({
      id: message.id,
      title: message.text.split("\n")[0].slice(0, 72) || "Assistant output",
      text: message.text,
      type: "markdown",
    }));
  for (const entry of state.snapshot?.session?.entries ?? []) {
    if (entry.type === "compaction" && typeof entry.summary === "string") {
      rows.push({ id: entry.id, title: "Context summary", text: entry.summary, type: "markdown" });
    }
  }
  return rows.toReversed();
}

function currentAgents() {
  const id = state.snapshot?.session?.id;
  return (
    state.snapshot?.agents?.find((snapshot) => snapshot.sessionId === id) ?? {
      records: [],
      availableAgents: [],
    }
  );
}

function viewHeading(eyebrow, title, action = "") {
  return `<header class="view-head"><div><h1>${escapeHtml(title)}</h1><p class="eyebrow">${escapeHtml(eyebrow)}</p></div>${action}</header>`;
}

function emptyState(_mark, title, copy) {
  return `<div class="empty"><div><h2>${escapeHtml(title)}</h2><p class="subtle">${escapeHtml(copy)}</p></div></div>`;
}

function projectTabs(active) {
  return `<nav class="local-tabs" aria-label="Project views">${PROJECT_TABS.map(
    ([route, label]) =>
      `<a href="#project/${route}" ${active === route ? 'aria-current="page"' : ""}>${escapeHtml(label)}</a>`,
  ).join("")}</nav>`;
}

function attentionMarkup(decisions) {
  return decisions.length
    ? `<section aria-labelledby="attention-title"><p id="attention-title" class="eyebrow">Needs you</p><div class="attention-list">${decisions
        .map(
          (decision) =>
            `<div class="attention-row"><div><div class="row-title">${escapeHtml(decision.agentName)}</div><div class="row-meta">${escapeHtml(decision.prompt)}</div></div><div class="attention-actions">${
              decision.kind === "question"
                ? `<button class="secondary" data-answer="${escapeHtml(decision.id)}">Answer</button>`
                : `<button class="primary" data-decision="${escapeHtml(decision.id)}" data-value="${decision.kind === "confirm" ? "yes" : "allow"}">${decision.kind === "confirm" ? "Yes" : "Allow"}</button><button class="danger" data-decision="${escapeHtml(decision.id)}" data-value="${decision.kind === "confirm" ? "no" : "deny"}">${decision.kind === "confirm" ? "No" : "Deny"}</button>`
            }</div></div>`,
        )
        .join("")}</div></section>`
    : "";
}

function runSummaryMarkup() {
  const records = currentAgents().records;
  if (records.length === 0) return "";
  const active = records.filter((record) => ["running", "needs-approval"].includes(record.status));
  const lead = active[0] ?? records[0];
  let label = records.length === 1 ? "1 run" : `${records.length} runs`;
  if (active.length === 1) label = "1 active run";
  else if (active.length > 1) label = `${active.length} active runs`;
  return `<a class="run-summary" href="#runs"><span><strong>${escapeHtml(label)}</strong><span>${escapeHtml(lead.summary || lead.task || lead.name)}</span></span><span aria-hidden="true">View runs</span></a>`;
}

function createWorkView() {
  const root = document.createElement("div");
  root.className = "work-view";
  root.innerHTML = `${viewHeading("Live session", "Work")}<div id="run-summary-slot"></div><div id="attention-slot"></div><div id="work-empty">${emptyState("W", "Ready when you are", "Send a task from this device. Replies, tools, and agent activity stay in sync.")}</div><button id="transcript-history" class="transcript-history" type="button" hidden>Earlier messages</button><div id="transcript" class="transcript" hidden></div><button id="transcript-latest" class="transcript-history" type="button" hidden>Jump to latest</button><div class="composer-wrap"><textarea id="composer" class="composer" rows="2" placeholder="Message SyPi" aria-label="Message SyPi">${escapeHtml(state.composerDraft)}</textarea><div id="attachment-list" class="attachment-list" aria-label="Attachments" aria-live="polite"></div><div class="composer-actions"><div class="composer-tools"><button id="copy-last-button" aria-label="Copy last assistant message">Copy last</button><button id="paste-button" aria-label="Paste clipboard into message">Paste</button><button id="voice-button" aria-label="Dictate message">Voice</button><button id="photo-button" aria-label="Choose photos">Photos</button><button id="camera-button" aria-label="Take photo">Camera</button><button id="attach-button" aria-label="Attach text files">Files</button><input id="photo-input" type="file" accept="image/*" multiple hidden /><input id="camera-input" type="file" accept="image/*" capture="environment" hidden /><input id="attachment-input" type="file" accept=".txt,.md,text/plain,text/markdown" multiple hidden /></div><button id="send-button" class="primary">Send</button></div></div>`;
  wireWork(root);
  return root;
}

function messageSignature(transcript) {
  if (transcript.length === 0)
    return `${state.renderedSessionId}:0:${state.transcriptWindowStart ?? 0}`;
  return `${state.renderedSessionId}:${state.transcriptWindowStart ?? 0}:${transcript
    .map(
      (message) =>
        `${String(message.id ?? "")}:${message.role}:${message.text.length}:${message.text.slice(-64)}`,
    )
    .join("|")}`;
}

function createMessageNode(message, index, key) {
  const role = message.role === "user" ? "user" : "assistant";
  const node = document.createElement("article");
  node.className = `message ${role}`;
  node.dataset.messageKey = key;
  node.dataset.messageIndex = String(index);
  node.innerHTML = `<div class="message-head"><span class="message-role">${escapeHtml(message.role)}</span>${
    role === "assistant"
      ? `<div class="message-actions"><button data-speak="${index}" aria-label="Read aloud">Listen</button><button data-stop-speech aria-label="Stop reading">Stop</button></div>`
      : ""
  }</div><div class="markdown">${markdown(message.text)}</div>`;
  return node;
}

function renderTranscript(root, transcript) {
  if (state.transcriptWindowStart === undefined) {
    state.transcriptWindowStart = Math.max(0, transcript.length - TRANSCRIPT_WINDOW_SIZE);
  }
  if (state.transcriptFollowBottom) {
    state.transcriptWindowStart = Math.max(0, transcript.length - TRANSCRIPT_WINDOW_SIZE);
  }
  const windowStart = Math.min(state.transcriptWindowStart, Math.max(0, transcript.length - 1));
  const visible = transcript.slice(windowStart, windowStart + TRANSCRIPT_WINDOW_SIZE);
  const signature = messageSignature(visible);
  if (signature === state.transcriptSignature) return;
  const container = root.querySelector("#transcript");
  const history = root.querySelector("#transcript-history");
  const latest = root.querySelector("#transcript-latest");
  const empty = root.querySelector("#work-empty");
  const restore = state.transcriptRestore;
  const wasAtBottom = state.transcriptFollowBottom;
  const previousHeight = container.scrollHeight;
  const activeNodes = new Set();
  let cursor = container.firstElementChild;
  visible.forEach((message, index) => {
    const absoluteIndex = windowStart + index;
    const key = String(message.id ?? `message-${absoluteIndex}`);
    const cached = state.messageRenderCache.get(key);
    const node =
      cached?.role === message.role && cached.text === message.text
        ? cached.node
        : createMessageNode(message, index, key);
    if (node !== cached?.node) {
      state.messageRenderCache.set(key, { role: message.role, text: message.text, node });
    }
    node.dataset.messageIndex = String(absoluteIndex);
    node.querySelector("[data-speak]")?.setAttribute("data-speak", String(absoluteIndex));
    activeNodes.add(node);
    if (node === cursor) cursor = cursor.nextElementSibling;
    else container.insertBefore(node, cursor);
  });
  let child = container.firstElementChild;
  while (child) {
    const next = child.nextElementSibling;
    if (!activeNodes.has(child)) child.remove();
    child = next;
  }
  for (const [key, cached] of state.messageRenderCache) {
    if (!activeNodes.has(cached.node)) state.messageRenderCache.delete(key);
  }
  container.hidden = visible.length === 0;
  empty.hidden = transcript.length > 0;
  if (history) {
    history.hidden = (windowStart <= 0 && state.entryWindowStart <= 0) || visible.length === 0;
    history.disabled = state.entriesLoading;
    history.textContent = state.entriesLoading ? "Loading earlier messages" : "Earlier messages";
  }
  if (latest) latest.hidden = windowStart + visible.length >= transcript.length;
  state.transcriptSignature = signature;
  const restoreScroll = () => {
    if (restore) {
      container.scrollTop = restore.scrollTop + (container.scrollHeight - previousHeight);
      state.transcriptRestore = undefined;
    } else if (wasAtBottom) {
      container.scrollTop = container.scrollHeight;
    }
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(restoreScroll);
  else restoreScroll();
}

function renderWork() {
  const sessionId = state.snapshot?.session?.id;
  if (!state.workView) state.workView = createWorkView();
  if (state.renderedSessionId !== sessionId) {
    state.renderedSessionId = sessionId;
    state.transcriptSignature = "";
    state.messageRenderCache.clear();
  }
  if (!state.workView.isConnected) elements.content.replaceChildren(state.workView);
  const title = state.workView.querySelector(".view-head h1");
  if (title) title.textContent = state.snapshot?.session?.idle ? "Work" : "Working";
  const runSummary = state.workView.querySelector("#run-summary-slot");
  const nextRunSummary = runSummaryMarkup();
  if (runSummary && runSummary.dataset.markup !== nextRunSummary) {
    runSummary.innerHTML = nextRunSummary;
    runSummary.dataset.markup = nextRunSummary;
  }
  const attention = state.workView.querySelector("#attention-slot");
  const nextAttention = attentionMarkup(state.snapshot?.pendingDecisions ?? []);
  if (attention && attention.dataset.markup !== nextAttention) {
    attention.innerHTML = nextAttention;
    attention.dataset.markup = nextAttention;
  }
  renderTranscript(state.workView, messages());
  renderAttachmentList();
}

function setSessionEntries(entries, start, total) {
  const session = state.snapshot?.session;
  if (!session) return;
  state.loadedEntries = entries;
  state.entryWindowStart = start;
  state.entryWindowTotal = total;
  session.entries = entries;
  if (session.entryWindow) session.entryWindow = { start, total };
}

function mergeEntryWindow(entries, start, total) {
  const existing = state.loadedEntries;
  if (existing.length === 0) {
    setSessionEntries(entries, start, total);
    return;
  }
  const currentStart = state.entryWindowStart;
  const mergedStart = Math.min(currentStart, start);
  const mergedEnd = Math.max(currentStart + existing.length, start + entries.length);
  const merged = Array.from({ length: mergedEnd - mergedStart });
  existing.forEach((entry, index) => {
    merged[currentStart - mergedStart + index] = entry;
  });
  entries.forEach((entry, index) => {
    merged[start - mergedStart + index] = entry;
  });
  setSessionEntries(
    merged.filter((entry) => entry !== undefined),
    mergedStart,
    Math.max(state.entryWindowTotal, total, mergedEnd),
  );
}

async function loadPreviousEntries() {
  if (state.entriesLoading || state.entryWindowStart <= 0 || !state.snapshot) return;
  const container = state.workView?.querySelector("#transcript");
  state.entriesLoading = true;
  state.transcriptRestore = container
    ? { scrollTop: container.scrollTop, scrollHeight: container.scrollHeight }
    : undefined;
  const before = state.entryWindowStart;
  try {
    const payload = await request(`api/entries?before=${before}&limit=${TRANSCRIPT_WINDOW_SIZE}`);
    const entries = Array.isArray(payload.entries) ? payload.entries : [];
    const start = Number.isInteger(payload.start)
      ? payload.start
      : Math.max(0, before - entries.length);
    const previousLength = state.loadedEntries.length;
    mergeEntryWindow(
      entries,
      start,
      Number.isInteger(payload.total) ? payload.total : state.entryWindowTotal,
    );
    const added = Math.max(0, state.loadedEntries.length - previousLength);
    state.transcriptWindowStart = Math.max(0, (state.transcriptWindowStart ?? 0) - added);
    if (entries.length === 0 || start <= 0) state.entryWindowStart = Math.max(0, start);
    renderWork();
  } catch (error) {
    state.transcriptRestore = undefined;
    toast(error instanceof Error ? error.message : "Earlier messages could not be loaded");
  } finally {
    state.entriesLoading = false;
    if (state.workView?.isConnected) renderWork();
  }
}

async function showEarlierMessages() {
  const current = state.transcriptWindowStart ?? 0;
  state.transcriptFollowBottom = false;
  if (current > 0) {
    state.transcriptWindowStart = Math.max(0, current - TRANSCRIPT_WINDOW_SIZE);
    state.transcriptSignature = "";
    renderWork();
    return;
  }
  await loadPreviousEntries();
}

function showLatestMessages() {
  state.transcriptFollowBottom = true;
  state.transcriptWindowStart = undefined;
  state.transcriptSignature = "";
  renderWork();
}

function wireWork(root) {
  root.querySelector("#send-button")?.addEventListener("click", () => void sendComposer());
  root.querySelector("#copy-last-button")?.addEventListener("click", () => void copyLastMessage());
  root.querySelector("#paste-button")?.addEventListener("click", () => void pasteClipboard());
  const composer = root.querySelector("#composer");
  composer?.addEventListener("input", () => {
    state.composerDraft = composer.value;
  });
  composer?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void sendComposer();
  });
  root.querySelector("#voice-button")?.addEventListener("click", startVoiceInput);
  const photoInput = root.querySelector("#photo-input");
  const cameraInput = root.querySelector("#camera-input");
  const attachmentInput = root.querySelector("#attachment-input");
  root.querySelector("#photo-button")?.addEventListener("click", () => photoInput?.click());
  root.querySelector("#camera-button")?.addEventListener("click", () => cameraInput?.click());
  root.querySelector("#attach-button")?.addEventListener("click", () => attachmentInput?.click());
  const transcript = root.querySelector("#transcript");
  transcript?.addEventListener("scroll", () => {
    state.transcriptFollowBottom =
      transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 32;
    if (transcript.scrollTop < 96) void showEarlierMessages();
  });
  root
    .querySelector("#transcript-history")
    ?.addEventListener("click", () => void showEarlierMessages());
  root.querySelector("#transcript-latest")?.addEventListener("click", showLatestMessages);
  photoInput?.addEventListener("change", () => void loadAttachments(photoInput));
  cameraInput?.addEventListener("change", () => void loadAttachments(cameraInput));
  attachmentInput?.addEventListener("change", () => void loadAttachments(attachmentInput));
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (!button || !root.contains(button)) return;
    if (button.dataset.decision) {
      void resolveDecision(button.dataset.decision, button.dataset.value);
      return;
    }
    if (button.dataset.answer) {
      const value = prompt("Answer this agent");
      if (value !== null) void resolveDecision(button.dataset.answer, value);
      return;
    }
    if (button.dataset.speak !== undefined) {
      const message = messages()[Number(button.dataset.speak)];
      if (message) speak(message.text);
      return;
    }
    if (button.hasAttribute("data-stop-speech")) speechSynthesis.cancel();
  });
  renderAttachmentList();
}

async function copyLastMessage() {
  const transcript = messages();
  let message;
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    if (transcript[index]?.role === "assistant" && transcript[index]?.text.trim()) {
      message = transcript[index];
      break;
    }
  }
  if (!message) {
    toast("There is no assistant message to copy yet");
    return;
  }
  try {
    await navigator.clipboard.writeText(message.text);
    toast("Last reply copied");
  } catch {
    toast("Clipboard access was denied");
  }
}

async function pasteClipboard() {
  const composer = state.workView?.querySelector("#composer");
  if (!composer) return;
  try {
    const text = await navigator.clipboard.readText();
    if (text === "") {
      toast("Clipboard is empty");
      return;
    }
    const start = composer.selectionStart ?? composer.value.length;
    const end = composer.selectionEnd ?? start;
    composer.setRangeText(text, start, end, "end");
    state.composerDraft = composer.value;
    composer.focus();
  } catch {
    toast("Clipboard access was denied; long-press the message field to paste");
  }
}

async function loadAttachments(input) {
  const files = [...input.files];
  const available = MAX_ATTACHMENTS - state.attachments.length;
  if (available === 0) {
    toast(`Remove an attachment before adding another; ${MAX_ATTACHMENTS} is the limit`);
    input.value = "";
    return;
  }
  if (files.length > available) toast(`Only the first ${available} selected items were added`);
  for (const file of files.slice(0, available)) {
    try {
      state.attachments.push(await readAttachment(file));
    } catch (error) {
      toast(error instanceof Error ? error.message : "Attachment could not be read");
    }
  }
  input.value = "";
  renderAttachmentList();
}

function renderAttachmentList() {
  const list = state.workView?.querySelector("#attachment-list");
  if (!list) return;
  list.replaceChildren();
  list.hidden = state.attachments.length === 0;
  state.attachments.forEach((attachment, index) => {
    const item = document.createElement("div");
    item.className = "attachment-item";
    if (attachment.mediaType.startsWith("image/")) {
      const preview = document.createElement("img");
      preview.className = "attachment-preview";
      preview.src = `data:${attachment.mediaType};base64,${attachment.data}`;
      preview.alt = "";
      item.append(preview);
    } else {
      const mark = document.createElement("span");
      mark.className = "attachment-mark";
      mark.textContent = "TXT";
      item.append(mark);
    }
    const copy = document.createElement("span");
    copy.className = "attachment-copy";
    const name = document.createElement("span");
    name.className = "attachment-name";
    name.textContent = attachment.name;
    const size = document.createElement("span");
    size.className = "attachment-size";
    size.textContent = formatBytes(attachment.size);
    copy.append(name, size);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attachment-remove";
    remove.setAttribute("aria-label", `Remove ${attachment.name}`);
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      state.attachments.splice(index, 1);
      renderAttachmentList();
    });
    item.append(copy, remove);
    list.append(item);
  });
}

function formatBytes(bytes) {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

async function readAttachment(file) {
  const directlySupported = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(
    file.type,
  );
  if (file.type.startsWith("image/") && (!directlySupported || file.size > MAX_IMAGE_BYTES)) {
    return compressImageAttachment(file);
  }
  return readBlobAttachment(file, file.name, file.type || "text/plain");
}

function readBlobAttachment(blob, name, mediaType) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result !== "string") {
        reject(new Error("attachment could not be read"));
        return;
      }
      const data = reader.result.split(",")[1] ?? "";
      if (data.length > MAX_ATTACHMENT_DATA) {
        reject(new Error(`${name} is too large; choose a file under 1 MB`));
        return;
      }
      resolve({ name, mediaType, data, size: blob.size });
    });
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(blob);
  });
}

async function compressImageAttachment(file) {
  const objectUrl = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise((resolve, reject) => {
      image.addEventListener("load", resolve, { once: true });
      image.addEventListener(
        "error",
        () => reject(new Error(`${file.name} is not a supported photo format`)),
        { once: true },
      );
      image.src = objectUrl;
    });
    const sourceWidth = image.naturalWidth;
    const sourceHeight = image.naturalHeight;
    if (sourceWidth === 0 || sourceHeight === 0) throw new Error(`${file.name} is empty`);
    let edge = MAX_IMAGE_EDGE;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const scale = Math.min(1, edge / Math.max(sourceWidth, sourceHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(sourceWidth * scale));
      canvas.height = Math.max(1, Math.round(sourceHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser cannot resize photos");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const quality = Math.max(0.46, 0.86 - attempt * 0.08);
      const blob = await canvasBlob(canvas, quality);
      if (blob.size <= MAX_IMAGE_BYTES) {
        const base = file.name.replace(/\.[^.]+$/u, "") || "photo";
        return readBlobAttachment(blob, `${base}.jpg`, "image/jpeg");
      }
      edge = Math.round(edge * 0.82);
    }
    throw new Error(`${file.name} could not be reduced below 1 MB`);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function canvasBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Photo could not be encoded"));
      },
      "image/jpeg",
      quality,
    );
  });
}

async function sendComposer() {
  const composer = state.workView?.querySelector("#composer");
  const content = composer?.value.trim() ?? state.composerDraft.trim();
  if (content === "" && state.attachments.length === 0) return;
  if (composer) composer.disabled = true;
  try {
    await request("api/messages", {
      method: "POST",
      body: {
        content,
        attachments: state.attachments.map(({ name, mediaType, data }) => ({
          name,
          mediaType,
          data,
        })),
        idempotencyKey: randomToken(),
      },
      queue: true,
    });
    state.attachments = [];
    state.composerDraft = "";
    if (composer) composer.value = "";
    renderAttachmentList();
    toast("Message sent");
  } catch (error) {
    toast(error.message);
  } finally {
    if (composer) composer.disabled = false;
  }
}

function startVoiceInput() {
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
  if (!Recognition) {
    toast("Voice input is not available in this browser");
    return;
  }
  const recognition = new Recognition();
  recognition.interimResults = true;
  recognition.continuous = false;
  const composer = state.workView?.querySelector("#composer");
  recognition.addEventListener("result", (event) => {
    if (composer) {
      composer.value = [...event.results].map((result) => result[0].transcript).join(" ");
      state.composerDraft = composer.value;
    }
  });
  recognition.addEventListener("error", () => toast("Voice input stopped"));
  recognition.start();
}

function speak(text) {
  if (!("speechSynthesis" in window)) {
    toast("Read aloud is not available in this browser");
    return;
  }
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.rate = 1;
  speechSynthesis.speak(utterance);
}

async function resolveDecision(requestId, value) {
  try {
    await request("api/decisions", { method: "POST", body: { requestId, value } });
    await refresh();
  } catch (error) {
    toast(error.message);
  }
}

function renderAgents() {
  const snapshot = currentAgents();
  const form = `<form id="spawn-form" class="inline-form"><select id="spawn-name" aria-label="Agent role">${snapshot.availableAgents.map((name) => `<option>${escapeHtml(name)}</option>`).join("")}</select><input id="spawn-task" class="field" required placeholder="What should this agent own?" /><button class="primary">Spawn</button></form>`;
  const rows = snapshot.records.length
    ? `<div class="agent-list">${snapshot.records
        .map(
          (agent) =>
            `<article class="agent-row"><span class="status-bar ${escapeHtml(agent.status)}"></span><div><div class="agent-name">${escapeHtml(agent.name)}</div><div class="agent-summary">${escapeHtml(agent.summary || agent.task)}</div><div class="row-meta">${escapeHtml(agent.status)}${agent.toolCalls ? ` · ${agent.toolCalls} tools` : ""}</div></div><div class="row-actions">${
              agent.status === "running" || agent.status === "needs-approval"
                ? `<button class="secondary" data-agent-send="${escapeHtml(agent.id)}">Message</button><button class="danger" data-agent-cancel="${escapeHtml(agent.id)}">Cancel</button>`
                : agent.isolated
                  ? `<button class="primary" data-agent-merge="${escapeHtml(agent.id)}">Merge</button><button class="danger" data-agent-prune="${escapeHtml(agent.id)}">Discard</button>`
                  : ""
            }</div></article>`,
        )
        .join("")}</div>`
    : emptyState(
        "A",
        "No agents in flight",
        "Spawn a focused role here. Each agent remains individually visible and controllable.",
      );
  elements.content.innerHTML = `${viewHeading("Run control", "Runs")}${form}${rows}`;
  elements.content.querySelector("#spawn-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = elements.content.querySelector("#spawn-name")?.value;
    const task = elements.content.querySelector("#spawn-task")?.value.trim();
    if (name && task) void agentCommand({ op: "spawn", name, task, worktree: true });
  });
  elements.content.querySelectorAll("[data-agent-send]").forEach((button) =>
    button.addEventListener("click", () => {
      const text = prompt("Message this agent");
      if (text) void agentCommand({ op: "send", agentId: button.dataset.agentSend, text });
    }),
  );
  for (const operation of ["cancel", "merge", "prune"]) {
    elements.content.querySelectorAll(`[data-agent-${operation}]`).forEach((button) =>
      button.addEventListener(
        "click",
        () =>
          void agentCommand({
            op: operation,
            agentId: button.dataset[`agent${operation[0].toUpperCase()}${operation.slice(1)}`],
          }),
      ),
    );
  }
}

async function agentCommand(body) {
  try {
    await request("api/agents", { method: "POST", body });
    await refresh();
  } catch (error) {
    toast(error.message);
  }
}

function renderArtifacts() {
  const rows = artifacts();
  if (rows.length === 0) {
    elements.content.innerHTML = `${viewHeading("Project output", "Output")}${projectTabs("artifacts")}${emptyState("R", "Nothing collected yet", "Markdown replies and summaries will gather here as the session works.")}`;
    return;
  }
  const selected = rows[Math.min(state.selectedArtifact, rows.length - 1)];
  const detail =
    state.artifactMode === "source"
      ? `<pre class="source-view">${escapeHtml(selected.text)}</pre>`
      : `<div class="markdown">${markdown(selected.text)}</div>`;
  elements.content.innerHTML = `${viewHeading("Project output", "Output")}${projectTabs("artifacts")}<div class="split-view"><div class="split-index artifact-list">${rows.map((row, index) => `<button class="artifact-row" data-artifact="${index}"><span><span class="row-title">${escapeHtml(row.title)}</span><span class="row-meta">Markdown</span></span><span aria-hidden="true">›</span></button>`).join("")}</div><article class="split-detail"><div class="artifact-head"><span class="eyebrow">${escapeHtml(selected.type)}</span><button id="source-toggle" class="quiet">${state.artifactMode === "source" ? "Rendered" : "Source"}</button></div>${detail}</article></div>`;
  elements.content.querySelectorAll("[data-artifact]").forEach((button) =>
    button.addEventListener("click", () => {
      state.selectedArtifact = Number(button.dataset.artifact);
      renderArtifacts();
    }),
  );
  elements.content.querySelector("#source-toggle")?.addEventListener("click", () => {
    state.artifactMode = state.artifactMode === "source" ? "render" : "source";
    renderArtifacts();
  });
}

async function showDiff() {
  try {
    const payload = await request("api/diff");
    const html = payload.diff
      .split("\n")
      .map(
        (line) =>
          `<span class="diff-line ${line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "remove" : line.startsWith("@@") ? "hunk" : ""}">${escapeHtml(line)}</span>`,
      )
      .join("");
    elements.content.innerHTML = `${viewHeading("Working tree", "Changes")}${projectTabs("changes")}<pre class="diff-view">${html || "No changes"}</pre>`;
  } catch (error) {
    toast(error.message);
  }
}

async function renderFiles() {
  elements.content.innerHTML = `${viewHeading("Project files", "Files")}${projectTabs("files")}${emptyState("F", "Loading files", "Reading the trusted project boundary.")}`;
  try {
    const payload = await request(`api/files?path=${encodeURIComponent(state.filePath)}`);
    const parent = state.filePath.includes("/")
      ? state.filePath.slice(0, state.filePath.lastIndexOf("/"))
      : "";
    const rows = [
      ...(state.filePath
        ? [{ name: "..", path: parent, kind: "directory", modifiedAt: "", sensitive: false }]
        : []),
      ...payload.files,
    ];
    const index = rows.length
      ? rows
          .map(
            (file) =>
              `<button class="file-row" data-file-path="${escapeHtml(file.path)}" data-file-kind="${file.kind}"><span><span class="row-title">${file.kind === "directory" ? "/ " : ""}${escapeHtml(file.name)}</span><span class="row-meta">${file.sensitive ? "Sensitive · " : ""}${file.size === undefined ? "Folder" : `${file.size} bytes`}</span></span><span aria-hidden="true">›</span></button>`,
          )
          .join("")
      : `<div class="empty"><p class="subtle">This folder is empty.</p></div>`;
    const detail = state.selectedFile
      ? `<div class="editor-head"><div><div class="row-title">${escapeHtml(state.selectedFile.path)}</div><div class="row-meta">${state.selectedFile.sensitive ? "Sensitive file" : state.selectedFile.etag.slice(0, 12)}</div></div><button id="save-file" class="primary">Save</button></div><textarea id="file-editor" class="editor" spellcheck="false">${escapeHtml(state.selectedFile.content)}</textarea>`
      : `<div class="empty"><p class="subtle">Choose a file to read or edit.</p></div>`;
    elements.content.innerHTML = `${viewHeading("Project files", "Files")}${projectTabs("files")}<div class="split-view"><div class="split-index file-list">${index}</div><div class="split-detail">${detail}</div></div>`;
    elements.content
      .querySelectorAll("[data-file-path]")
      .forEach((button) =>
        button.addEventListener(
          "click",
          () => void openFile(button.dataset.filePath, button.dataset.fileKind),
        ),
      );
    elements.content.querySelector("#save-file")?.addEventListener("click", () => void saveFile());
  } catch (error) {
    elements.content.innerHTML = `${viewHeading("Project files", "Files")}${projectTabs("files")}${emptyState("!", "Files unavailable", error.message)}`;
  }
}

async function openFile(path, kind) {
  if (kind === "directory") {
    state.filePath = path;
    state.selectedFile = undefined;
    await renderFiles();
    return;
  }
  try {
    state.selectedFile = await request(`api/file?path=${encodeURIComponent(path)}`);
    await renderFiles();
  } catch (error) {
    toast(error.message);
  }
}

async function saveFile() {
  const content = elements.content.querySelector("#file-editor")?.value;
  if (!state.selectedFile || content === undefined) return;
  const acknowledgeSensitive =
    !state.selectedFile.sensitive ||
    confirm("This file may contain credentials or secrets. Save it anyway?");
  if (!acknowledgeSensitive) return;
  try {
    state.selectedFile = await request("api/file", {
      method: "PUT",
      body: {
        path: state.selectedFile.path,
        content,
        expectedEtag: state.selectedFile.etag,
        acknowledgeSensitive,
      },
      queue: true,
    });
    toast("File saved");
    await renderFiles();
  } catch (error) {
    toast(error.message);
  }
}

function terminalKeyButtons(secondary) {
  return TERMINAL_KEYS.filter((key) => Boolean(key.secondary) === secondary)
    .map(
      (key) =>
        `<button type="button" class="terminal-key" data-terminal-key="${key.id}" aria-label="${key.name}" ${state.terminalId ? "" : "disabled"}>${key.label}</button>`,
    )
    .join("");
}

function renderTerminal() {
  const trusted = state.snapshot?.session?.trusted;
  if (!trusted) {
    elements.content.innerHTML = `${viewHeading("Project shell", "Terminal")}${projectTabs("terminal")}${emptyState(">", "Terminal locked", "Remote shell access is available only after this project is trusted in SyPi.")}`;
    return;
  }
  const terminalKey = state.terminalId ?? "stopped";
  if (
    elements.content.querySelector("#terminal-output") &&
    elements.content.dataset.terminalId === terminalKey
  ) {
    updateTerminalOutput();
    return;
  }
  const action = state.terminalId
    ? '<button id="stop-terminal" class="danger">Stop</button>'
    : '<button id="start-terminal" class="primary">Start terminal</button>';
  elements.content.innerHTML = `${viewHeading("Project shell", "Terminal", action)}${projectTabs("terminal")}<div class="terminal-head"><span class="row-meta">Commands run with the same local permissions as SyPi</span><span class="row-meta">${state.terminalId ? (state.terminalPty ? "PTY connected" : "Basic shell connected") : "Stopped"}</span></div><pre id="terminal-output" class="terminal-output" tabindex="0" aria-label="Terminal output; hardware keyboard input is sent to the terminal">${escapeHtml(state.terminalText || "Start a terminal when you need direct shell access.\n")}</pre><div class="terminal-input-dock"><div class="terminal-controls" aria-label="Terminal keys"><div class="terminal-keybar">${terminalKeyButtons(false)}</div><details class="terminal-more"><summary>More keys</summary><div class="terminal-key-grid">${terminalKeyButtons(true)}</div></details></div><form id="terminal-form" class="terminal-form"><input id="terminal-input" class="field mono" type="text" inputmode="text" enterkeyhint="send" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Type a command" aria-label="Terminal command" ${state.terminalId ? "" : "disabled"}/><button class="primary" ${state.terminalId ? "" : "disabled"}>Send</button></form><p class="terminal-key-hint">Touch keys send immediately. Type a command above and tap Send.</p></div>`;
  elements.content.dataset.terminalId = terminalKey;
  elements.content
    .querySelector("#start-terminal")
    ?.addEventListener("click", () => void startTerminal());
  elements.content
    .querySelector("#stop-terminal")
    ?.addEventListener("click", () => void stopTerminal());
  elements.content.querySelector("#terminal-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = elements.content.querySelector("#terminal-input");
    if (input?.value && state.terminalId) {
      sendTerminalText(`${input.value}\n`);
      input.value = "";
    }
  });
  elements.content.querySelectorAll("[data-terminal-key]").forEach((button) => {
    button.addEventListener("click", () => {
      const key = TERMINAL_KEYS.find((candidate) => candidate.id === button.dataset.terminalKey);
      if (key) sendTerminalText(key.text);
    });
  });
  const output = elements.content.querySelector("#terminal-output");
  if (output) {
    output.scrollTop = output.scrollHeight;
    output.addEventListener("keydown", (event) => {
      const text = terminalTextForKeyboardEvent(event);
      if (text === undefined) return;
      event.preventDefault();
      sendTerminalText(text);
    });
  }
}

function updateTerminalOutput() {
  const output = elements.content.querySelector("#terminal-output");
  if (!output) return;
  const focused = document.activeElement === output;
  const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 24;
  const previousTop = output.scrollTop;
  output.textContent =
    state.terminalText || "Start a terminal when you need direct shell access.\n";
  if (atBottom) output.scrollTop = output.scrollHeight;
  else output.scrollTop = previousTop;
  if (focused) output.focus({ preventScroll: true });
}

function terminalTextForKeyboardEvent(event) {
  if (event.metaKey) return undefined;
  const special = {
    ArrowLeft: "\u001b[D",
    ArrowUp: "\u001b[A",
    ArrowDown: "\u001b[B",
    ArrowRight: "\u001b[C",
    Escape: "\u001b",
    Tab: "\t",
    Home: "\u001b[H",
    End: "\u001b[F",
    PageUp: "\u001b[5~",
    PageDown: "\u001b[6~",
    Delete: "\u001b[3~",
    Backspace: "\u007f",
    Enter: "\r",
  };
  if (special[event.key] !== undefined) return special[event.key];
  if (event.ctrlKey && event.key.length === 1) {
    const code = event.key.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  }
  if (event.altKey && event.key.length === 1) return `\u001b${event.key}`;
  if (!event.ctrlKey && !event.altKey && event.key.length === 1) return event.key;
  return undefined;
}

function sendTerminalText(text) {
  const id = state.terminalId;
  if (!id) return;
  state.terminalWriteChain = state.terminalWriteChain
    .then(() =>
      request("api/terminal", {
        method: "POST",
        body: { op: "write", id, text },
      }),
    )
    .catch((error) => toast(error instanceof Error ? error.message : "Terminal input failed"));
}

async function startTerminal() {
  try {
    const result = await request("api/terminal", {
      method: "POST",
      body: { op: "start", columns: 100, rows: 28 },
    });
    state.terminalId = result.id;
    state.terminalPty = result.pty;
    state.terminalText = result.pty ? "" : "PTY unavailable; using a basic shell stream.\n";
    renderTerminal();
  } catch (error) {
    toast(error.message);
  }
}

async function stopTerminal() {
  if (!state.terminalId) return;
  await request("api/terminal", {
    method: "POST",
    body: { op: "stop", id: state.terminalId },
  }).catch((error) => toast(error.message));
  state.terminalId = undefined;
  state.terminalPty = false;
  renderTerminal();
}

function renderSettings() {
  const settings = state.snapshot.settings;
  const rules = settings.approvalRules ?? [];
  const devices = state.snapshot.devices ?? [];
  elements.content.innerHTML = `${viewHeading("Private host", "Settings")}<form id="settings-form" class="settings-form"><label><span class="field-label">Network</span><select id="setting-exposure"><option value="tailnet" ${settings.exposure === "tailnet" ? "selected" : ""}>Private tailnet</option><option value="local" ${settings.exposure === "local" ? "selected" : ""}>This computer only</option></select></label><label><span class="field-label">Local port</span><input id="setting-port" class="field" type="number" min="1024" max="65535" value="${settings.port}" /></label><label class="setting-row"><span><span class="row-title">Completed-turn notifications</span><span class="row-meta">Use Web Push even when this PWA is closed</span></span><input id="setting-notify" class="switch" type="checkbox" ${settings.notifyCompletedTurns ? "checked" : ""}/></label><button class="primary">Save settings</button></form><section><p class="eyebrow">Approval rules</p><form id="rule-form" class="inline-form"><input id="rule-agent" class="field" placeholder="Agent name or *" value="*" /><input id="rule-contains" class="field" required placeholder="Permission prompt contains" /><select id="rule-action" aria-label="Rule decision"><option value="allow">Allow</option><option value="deny">Deny</option></select><button class="secondary">Add rule</button></form><div class="settings-list">${rules.map((rule) => `<div class="setting-row"><span><span class="row-title">${escapeHtml(rule.action)} · ${escapeHtml(rule.agent)}</span><span class="row-meta">contains “${escapeHtml(rule.contains)}”</span></span><button class="danger" data-remove-rule="${escapeHtml(rule.id)}">Remove</button></div>`).join("") || '<p class="subtle">No automatic approval rules. Requests wait for you.</p>'}</div></section><section class="section-gap"><p class="eyebrow">Paired devices</p><div class="settings-list">${devices.map((device) => `<div class="setting-row"><span><span class="row-title">${escapeHtml(device.name)}</span><span class="row-meta">Last seen ${new Date(device.lastSeenAt).toLocaleString()}</span></span><button class="danger" data-revoke-device="${escapeHtml(device.id)}">Revoke</button></div>`).join("")}</div></section>`;
  elements.content.querySelector("#settings-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveSettings({
      ...settings,
      exposure: elements.content.querySelector("#setting-exposure").value,
      port: Number(elements.content.querySelector("#setting-port").value),
      notifyCompletedTurns: elements.content.querySelector("#setting-notify").checked,
    });
  });
  elements.content.querySelector("#rule-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const agent = elements.content.querySelector("#rule-agent").value.trim();
    const contains = elements.content.querySelector("#rule-contains").value.trim();
    const action = elements.content.querySelector("#rule-action").value;
    if (contains)
      void saveSettings({
        ...settings,
        approvalRules: [...rules, { id: randomToken(), agent: agent || "*", contains, action }],
      });
  });
  elements.content.querySelectorAll("[data-remove-rule]").forEach((button) =>
    button.addEventListener(
      "click",
      () =>
        void saveSettings({
          ...settings,
          approvalRules: rules.filter((rule) => rule.id !== button.dataset.removeRule),
        }),
    ),
  );
  elements.content
    .querySelectorAll("[data-revoke-device]")
    .forEach((button) =>
      button.addEventListener("click", () => void revokeDevice(button.dataset.revokeDevice)),
    );
}

async function saveSettings(settings) {
  try {
    const result = await request("api/settings", { method: "PUT", body: settings });
    if (result.restartRequired) toast("Port saved; restart /remote to apply it");
    await refresh();
  } catch (error) {
    toast(error.message);
  }
}

async function revokeDevice(id) {
  if (!confirm("Revoke this device immediately?")) return;
  try {
    await request(`api/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (id === state.identity.device.id) {
      await databaseDelete("state", "identity");
      location.reload();
      return;
    }
    await refresh();
  } catch (error) {
    toast(error.message);
  }
}

function render() {
  if (!state.snapshot) return;
  if (elements.workspaceName) {
    elements.workspaceName.textContent =
      state.snapshot.session.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "Workspace";
  }
  if (elements.sessionName)
    elements.sessionName.textContent = state.snapshot.session.name || "Untitled session";
  renderNavigation();
  if (state.route === "work") renderWork();
  else if (state.route === "runs") renderAgents();
  else if (state.route === "project") {
    if (state.projectTab === "files") void renderFiles();
    else if (state.projectTab === "terminal") renderTerminal();
    else if (state.projectTab === "artifacts") renderArtifacts();
    else void showDiff();
  } else renderSettings();
}

function renderNavigation() {
  const html = NAV.map(
    ([route, label, path]) =>
      `<a class="nav-item" href="#${route}" ${state.route === route ? 'aria-current="page"' : ""}><svg class="nav-symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"/></svg><span>${escapeHtml(label)}</span></a>`,
  ).join("");
  if (elements.desktopNav) elements.desktopNav.innerHTML = html;
  if (elements.mobileNav) elements.mobileNav.innerHTML = html;
}

async function refresh() {
  if (state.refreshPromise) {
    state.refreshQueued = true;
    return state.refreshPromise;
  }
  state.refreshPromise = (async () => {
    try {
      const next = await request("api/snapshot");
      adoptSnapshot(next);
      setConnection(true);
      render();
    } catch (error) {
      setConnection(false);
      toast(error instanceof Error ? error.message : "Snapshot refresh failed");
    } finally {
      state.refreshPromise = undefined;
      if (state.refreshQueued) {
        state.refreshQueued = false;
        void refresh();
      }
    }
  })();
  return state.refreshPromise;
}

function adoptSnapshot(next) {
  const nextSession = next.session;
  const nextId = nextSession?.id;
  const sessionChanged = state.snapshot?.session?.id !== nextId;
  const incoming = Array.isArray(nextSession?.entries) ? nextSession.entries : [];
  const window = nextSession?.entryWindow;
  state.snapshot = next;
  if (sessionChanged) {
    state.loadedEntries = [];
    state.transcriptWindowStart = undefined;
    state.transcriptSignature = "";
    state.messageRenderCache.clear();
  }
  if (
    !window ||
    !Number.isInteger(window.start) ||
    !Number.isInteger(window.total) ||
    sessionChanged
  ) {
    setSessionEntries(
      incoming,
      Number.isInteger(window?.start) ? window.start : 0,
      Number.isInteger(window?.total) ? window.total : incoming.length,
    );
    return;
  }
  mergeEntryWindow(incoming, window.start, window.total);
}

function scheduleRefresh() {
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => void refresh(), 120);
}

function setConnection(connected) {
  state.connected = connected;
  elements.connectionDot.className = `connection-dot ${connected ? "live" : "offline"}`;
  elements.connectionLabel.textContent = connected ? "Live" : "Offline";
}

async function eventLoop() {
  while (state.identity) {
    try {
      const path = `api/events?after=${state.eventRevision}`;
      const url = apiUrl(path);
      const headers = await signedHeaders("GET", url, "");
      const response = await fetch(url, { headers, cache: "no-store" });
      if (!response.ok || !response.body) throw new Error("event stream unavailable");
      setConnection(true);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        buffer += decoder.decode(result.value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) processEventFrame(frame);
      }
    } catch {
      setConnection(false);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
  }
}

function processEventFrame(frame) {
  const data = frame
    .split("\n")
    .find((line) => line.startsWith("data: "))
    ?.slice(6);
  if (!data) return;
  try {
    const event = JSON.parse(data);
    state.eventRevision = Math.max(state.eventRevision, event.revision ?? 0);
    if (event.type === "terminal.output" && event.payload?.id === state.terminalId) {
      state.terminalText = `${state.terminalText}${event.payload.text}`.slice(-200_000);
      if (state.route === "project" && state.projectTab === "terminal") updateTerminalOutput();
      return;
    }
    if (event.type === "terminal.exit" && event.payload?.id === state.terminalId) {
      state.terminalText += `\n[process exited ${event.payload.code}]\n`;
      state.terminalId = undefined;
      state.terminalPty = false;
      if (state.route === "project" && state.projectTab === "terminal") renderTerminal();
      return;
    }
    if (event.type === "message.updated" || event.type === "tool.updated") return;
    scheduleRefresh();
  } catch {
    scheduleRefresh();
  }
}

function toast(message) {
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = message;
  elements.toasts.append(item);
  setTimeout(() => item.remove(), 5_000);
}

function pairingFailure(error) {
  if (!window.isSecureContext) {
    return "Pairing needs a secure link (HTTPS or localhost). Open the private SyPi link in its original browser.";
  }
  if (!globalThis.crypto?.subtle) {
    return "This browser does not provide WebCrypto. Update it or use the latest Safari, Chrome, or Firefox.";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/expired|invalid pairing|pairing link/i.test(message)) {
    return "This pairing link has expired. Run /remote pair in SyPi and open the new link.";
  }
  if (!navigator.onLine || error instanceof TypeError) {
    return "SyPi could not be reached. Check the private network connection, then retry pairing.";
  }
  return message || "Pairing failed. Check the private network connection, then retry.";
}

async function pairDevice() {
  if (!pairingTicket || state.pairingInFlight) return;
  state.pairingInFlight = true;
  if (elements.pairButton) {
    elements.pairButton.disabled = true;
    elements.pairButton.textContent = "Pairing device";
  }
  if (elements.pairStatus) elements.pairStatus.textContent = "Creating a key on this device.";
  if (elements.pairError) elements.pairError.textContent = "";
  try {
    if (!window.isSecureContext) throw new Error("pairing requires a secure context");
    if (!globalThis.crypto?.subtle) throw new Error("WebCrypto is unavailable");
    const pair = await globalThis.crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const privateKey = await globalThis.crypto.subtle.exportKey("jwk", pair.privateKey);
    const publicKey = await globalThis.crypto.subtle.exportKey("jwk", pair.publicKey);
    const response = await fetch(apiUrl("api/pair"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ticket: pairingTicket,
        name: elements.deviceName?.value.trim() || navigator.platform || "browser",
        publicKey,
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error ?? "Pairing failed");
    state.identity = { device: payload.device, privateKey, vapidPublicKey: payload.vapidPublicKey };
    await databasePut("state", state.identity, "identity");
    if (elements.pairStatus) elements.pairStatus.textContent = "Paired. Opening your workspace.";
    history.replaceState(null, "", `${location.pathname}${location.search}#work`);
    showApp();
  } catch (error) {
    if (elements.pairError) elements.pairError.textContent = pairingFailure(error);
    if (elements.pairStatus) elements.pairStatus.textContent = "This device is not connected yet.";
    if (elements.pairButton) {
      elements.pairButton.disabled = false;
      elements.pairButton.textContent = "Try pairing again";
    }
  } finally {
    state.pairingInFlight = false;
  }
}

function showApp() {
  elements.pairing.hidden = true;
  elements.unpaired.hidden = true;
  elements.app.hidden = false;
  state.route = routeFromHash();
  renderNavigation();
  void refresh();
  void eventLoop();
  void flushQueue();
}

function routeFromHash() {
  const [value, tab] = location.hash.slice(1).split("/");
  if (value === "agents") return "runs";
  if (["artifacts", "files", "terminal"].includes(value)) {
    state.projectTab = value;
    return "project";
  }
  if (value === "settings") return "more";
  if (value === "project") {
    state.projectTab = PROJECT_TABS.some(([route]) => route === tab) ? tab : "changes";
    return "project";
  }
  return NAV.some(([route]) => route === value) ? value : "work";
}

function renderSessions() {
  const sessions = state.snapshot?.session?.sessions ?? [];
  elements.sessionList.innerHTML = sessions.length
    ? sessions
        .map(
          (session) =>
            `<button class="session-row" data-session-path="${escapeHtml(session.path)}"><span><span class="row-title">${escapeHtml(session.name || session.firstMessage || "Untitled session")}</span><span class="row-meta">${new Date(session.modified).toLocaleString()} · ${session.messageCount} messages</span></span><span aria-hidden="true">›</span></button>`,
        )
        .join("")
    : '<p class="subtle">No other sessions in this project.</p>';
  elements.sessionList
    .querySelectorAll("[data-session-path]")
    .forEach((button) =>
      button.addEventListener("click", () => void switchSession(button.dataset.sessionPath)),
    );
}

async function switchSession(path) {
  try {
    await request("api/sessions/switch", { method: "POST", body: { path } });
    elements.sessionDialog.close();
    await refresh();
  } catch (error) {
    toast(error.message);
  }
}

async function enableNotifications() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    toast("Push notifications are not available in this browser");
    return;
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    toast("Notifications remain off");
    return;
  }
  const registration = await navigator.serviceWorker.ready;
  const key = state.snapshot?.vapidPublicKey ?? state.identity.vapidPublicKey;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  await request("api/push", { method: "POST", body: subscription.toJSON() });
  toast("Notifications enabled");
}

function syncVisualViewport() {
  const viewport = window.visualViewport;
  const height = viewport?.height ?? window.innerHeight;
  const keyboardInset = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0));
  document.documentElement.style.setProperty("--visual-viewport-height", `${height}px`);
  document.documentElement.style.setProperty("--keyboard-inset", `${keyboardInset}px`);
  const active = document.activeElement;
  if (
    keyboardInset > 0 &&
    active instanceof HTMLElement &&
    ["INPUT", "TEXTAREA"].includes(active.tagName)
  ) {
    requestAnimationFrame(() => active.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }
}

syncVisualViewport();
window.visualViewport?.addEventListener("resize", syncVisualViewport);
window.visualViewport?.addEventListener("scroll", syncVisualViewport);
window.addEventListener("resize", syncVisualViewport);

window.addEventListener("hashchange", () => {
  state.route = routeFromHash();
  render();
  elements.content?.focus();
});
window.addEventListener("online", () => {
  void flushQueue();
  void refresh();
});
window.addEventListener("offline", () => setConnection(false));
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  state.installPrompt = event;
  elements.installButton.hidden = false;
});
elements.installButton.addEventListener("click", () => void installApp());

async function installApp() {
  await state.installPrompt?.prompt();
  state.installPrompt = undefined;
  elements.installButton.hidden = true;
}

elements.notifyButton.addEventListener("click", () => void enableNotifications());
elements.sessionButton.addEventListener("click", () => {
  renderSessions();
  elements.sessionDialog.showModal();
});
elements.sessionDialog
  .querySelector("[data-close-dialog]")
  .addEventListener("click", () => elements.sessionDialog.close());
elements.newSession.addEventListener("click", () => void createSession());

async function createSession() {
  try {
    await request("api/sessions/new", { method: "POST", body: {} });
    elements.sessionDialog.close();
    await refresh();
  } catch (error) {
    toast(error.message);
  }
}
elements.pairForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  void pairDevice();
});

if ("serviceWorker" in navigator) void navigator.serviceWorker.register("sw.js");

const pairingTicket = new URLSearchParams(location.hash.slice(1)).get("pair") ?? "";
if (pairingTicket) history.replaceState(null, "", `${location.pathname}${location.search}#pairing`);
state.identity = await databaseGet("state", "identity");
if (pairingTicket) {
  elements.pairing.hidden = false;
  if (elements.deviceName && elements.deviceName.value === "") {
    elements.deviceName.value = navigator.platform || "browser";
  }
  void pairDevice();
} else if (state.identity) {
  showApp();
} else {
  elements.unpaired.hidden = false;
}
