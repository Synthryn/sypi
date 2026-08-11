import {
  consumeFailedSendDraft,
  failureForMessage,
  matchesPersistedStreamMessage,
  overlayEventMessages,
  reconcileSendStates,
  clearAcceptedSendAttachments,
  terminalFailureEventKey,
} from "./send-state.js";
import { createSerializedQueueFlusher } from "./offline-queue.js";
import {
  createSessionControllerStore,
  createSessionStateStore,
  markSessionRead,
  sessionHasPendingWork,
  sessionIndicator,
} from "./session-state.js";
import { sessionMetadata, sessionTitle } from "./session-picker.js";
import {
  boundEntryWindow,
  TRANSCRIPT_RETAINED_ENTRY_LIMIT,
  transcriptLayoutSignature,
  transcriptWindowBounds,
} from "./transcript-window.js";
import { setExternalStyle } from "./dynamic-style.js";
import {
  filterModelCatalog,
  modelCatalogMatchesActive,
  modelCatalogMatchesSession,
  modelFor,
  modelInputLabel,
  normalizeModelCatalog,
} from "./model-picker.js";
import {
  TerminalOutputRing,
  terminalCanAcceptInput,
  terminalCapability,
  terminalIsActive,
  terminalStatusLabel as terminalIslandStatusLabel,
} from "./terminal-island.js";

const NAV = [
  ["work", "Work", "M4 6.5h16M4 12h16M4 17.5h10"],
  ["runs", "Runs", "M5 5.5h14v13H5z M8 9h8M8 12h5M8 15h3", "multiAgent"],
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
const TRANSCRIPT_ESTIMATED_HEIGHT = 118;
const TRANSCRIPT_METRIC_LIMIT = 512;
const TRANSCRIPT_MAX_ACTIVITY = 4;
const PREFERENCES_KEY = "sypi-remote.preferences.v1";
const OPTIONAL_MODULES = [
  "./diff.js",
  "./actions.js",
  "./extensions.js",
  "./content.js",
  "./preferences.js",
  "./push.js",
  "./runs.js",
  "./onboarding.js",
  "./upload.js",
  "./install.js",
];
const DEFAULT_PREFERENCES = {
  density: "comfortable",
  theme: "system",
  panels: {
    runSummary: true,
    attention: true,
    activity: true,
  },
};
const MAX_ATTACHMENTS = 4;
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
  installController: undefined,
  installFactory: undefined,
  installStatus: undefined,
  pushController: undefined,
  pushFactory: undefined,
  pushStatus: undefined,
  selectedArtifact: 0,
  artifactMode: "render",
  filePath: "",
  selectedFile: undefined,
  fileFilter: "",
  fileSaveState: "clean",
  terminalId: undefined,
  terminalPty: false,
  terminalOutput: new TerminalOutputRing(),
  terminalWriteChain: Promise.resolve(),
  terminalResizeChain: Promise.resolve(),
  terminalResizeObserver: undefined,
  terminalResizeTimer: undefined,
  terminalResizeFailureKey: undefined,
  terminalSize: undefined,
  terminalStatus: "stopped",
  terminalPaused: false,
  terminalFollow: true,
  terminalActionPending: false,
  terminalOutputRevisions: new Set(),
  composerDraft: "",
  uploadController: undefined,
  uploadFactory: undefined,
  sendStates: new Map(),
  sendSequence: 0,
  eventMessages: new Map(),
  streamMessage: undefined,
  streamMessageKey: undefined,
  streamMessageEnded: false,
  workView: undefined,
  messageRenderCache: new Map(),
  remoteMessageRows: undefined,
  remoteMessageRowsSource: undefined,
  messageProjection: undefined,
  messageProjectionSource: undefined,
  messageProjectionRevision: 0,
  messageProjectionCacheRevision: -1,
  transcriptSignature: "",
  renderedSessionId: undefined,
  loadedEntries: [],
  entryWindowStart: 0,
  entryWindowTotal: 0,
  detachedEntryWindow: undefined,
  transcriptWindowStart: undefined,
  transcriptFollowBottom: true,
  transcriptRestore: undefined,
  entriesLoading: false,
  refreshPromise: undefined,
  refreshQueued: false,
  pendingSessionId: undefined,
  refreshReasons: new Set(),
  pairingInFlight: false,
  refreshTimer: undefined,
  refreshDueAt: 0,
  transientRenderFrame: undefined,
  activeModuleId: undefined,
  activeModuleRoot: undefined,
  moduleRoots: new Map(),
  mountedModules: new Map(),
  moduleSignatures: new Map(),
  moduleRegistry: new Map(),
  optionalModulesPromise: undefined,
  composerDeliveryModes: new Map(),
  extensionController: undefined,
  extensionManifestSignature: "",
  actionController: undefined,
  actionMessageSignature: "",
  actionConnected: undefined,
  actionOnline: undefined,
  diffFactory: undefined,
  diffViewer: undefined,
  diffViewerRoot: undefined,
  contentViewerMount: undefined,
  contentViewer: undefined,
  contentViewerTarget: undefined,
  contentViewerKey: undefined,
  preferencesEventListener: undefined,
  preferencesModule: undefined,
  preferencesController: undefined,
  onboardingModule: undefined,
  onboardingController: undefined,
  liveActivity: new Map(),
  transcriptMetrics: new Map(),
  preferences: undefined,
  themeMediaQuery: undefined,
  actionDialog: undefined,
  dialogReturnFocus: undefined,
  dialogResolve: undefined,
  dialogResult: undefined,
  dialogKeyHandler: undefined,
  modelCatalog: undefined,
  modelCatalogStatus: "idle",
  modelCatalogSessionId: undefined,
  /** @type {Promise<void> | undefined} */
  modelCatalogRequest: undefined,
  modelFilter: "",
  modelSelectionInFlight: false,
  modelSelectionError: undefined,
};

const uploadControllerStore = createSessionControllerStore((sessionId) => {
  const factory = state.uploadFactory;
  if (typeof factory !== "function") return undefined;
  return factory({
    document,
    limits: { maxCount: MAX_ATTACHMENTS },
    focusTarget: () => state.workView?.querySelector("#composer"),
    onChange: ({ attachments }) => {
      const session = existingSessionStateFor(sessionId);
      if (session === undefined) return;
      session.attachments = attachments.map(({ name, mediaType, data }) => ({
        name,
        mediaType,
        data,
      }));
    },
    onStatus: ({ message, kind }) => {
      if (kind === "error" || kind === "warning") toast(message);
    },
  });
});
const sessionStateStore = createSessionStateStore(undefined, (session) => {
  const controller = uploadControllerStore.evict(session.id);
  if (state.uploadController === controller) {
    state.uploadController = undefined;
  }
});
const SESSION_STATE_KEYS = [
  "composerDraft",
  "attachments",
  "pendingRequests",
  "sendStates",
  "sendSequence",
  "eventMessages",
  "streamMessage",
  "streamMessageKey",
  "streamMessageEnded",
  "messageRenderCache",
  "remoteMessageRows",
  "remoteMessageRowsSource",
  "messageProjection",
  "messageProjectionSource",
  "messageProjectionRevision",
  "messageProjectionCacheRevision",
  "transcriptSignature",
  "loadedEntries",
  "entryWindowStart",
  "entryWindowTotal",
  "detachedEntryWindow",
  "transcriptWindowStart",
  "transcriptFollowBottom",
  "transcriptRestore",
  "entriesLoading",
  "liveActivity",
  "transcriptMetrics",
];

function activeSessionState() {
  return sessionStateStore.get(sessionStateStore.activeId() ?? "__pending__");
}

function sessionStateFor(id) {
  return sessionStateStore.get(id);
}

function existingSessionStateFor(id) {
  return sessionStateStore.peek(id);
}

function activateSessionState(id) {
  return sessionStateStore.activate(id);
}

function isActiveSession(id) {
  return sessionStateStore.activeId() === id;
}

for (const key of SESSION_STATE_KEYS) {
  Object.defineProperty(state, key, {
    configurable: true,
    enumerable: true,
    get: () => activeSessionState()[key],
    set: (value) => {
      activeSessionState()[key] = value;
    },
  });
}

const elements = {
  app: document.querySelector("#app"),
  pairing: document.querySelector("#pairing"),
  unpaired: document.querySelector("#unpaired"),
  pairForm: document.querySelector("#pair-form"),
  pairStatus: document.querySelector("#pair-status"),
  pairButton: document.querySelector("#pair-button"),
  pairError: document.querySelector("#pair-error"),
  deviceName: document.querySelector("#device-name"),
  commandPaletteEntry: document.querySelector("#command-palette-entry"),
  mobileCommandPaletteEntry: document.querySelector("#mobile-command-palette-entry"),
  desktopNav: document.querySelector("#desktop-nav"),
  mobileNav: document.querySelector("#mobile-nav"),
  sessionRailList: document.querySelector("#session-rail-list"),
  railNewSession: document.querySelector("#rail-new-session"),
  content: document.querySelector("#content"),
  connectionDot: document.querySelector("#connection-dot"),
  connectionLabel: document.querySelector("#connection-label"),
  workspaceName: document.querySelector("#workspace-name"),
  sessionName: document.querySelector("#session-name"),
  sessionButton: document.querySelector("#session-button"),
  sessionDialog: document.querySelector("#session-dialog"),
  sessionList: document.querySelector("#session-list"),
  newSession: document.querySelector("#new-session"),
  modelButton: document.querySelector("#model-button"),
  modelName: document.querySelector("#model-name"),
  modelDialog: document.querySelector("#model-dialog"),
  modelFilter: document.querySelector("#model-filter"),
  modelStatus: document.querySelector("#model-status"),
  modelRetry: document.querySelector("#model-retry"),
  modelList: document.querySelector("#model-list"),
  notifyButton: document.querySelector("#notify-button"),
  installButton: document.querySelector("#install-button"),
  routeStatus: document.querySelector("#route-status"),
  toasts: document.querySelector("#toast-region"),
};

let toastTimeout;
let toastVersion = 0;

function isRecord(value) {
  return value !== null && typeof value === "object";
}

function preferenceValue(value, fallback, allowed) {
  return typeof value === "string" && allowed.includes(value) ? value : fallback;
}

function readPreferences() {
  const fallback = {
    density: DEFAULT_PREFERENCES.density,
    theme: DEFAULT_PREFERENCES.theme,
    panels: { ...DEFAULT_PREFERENCES.panels },
  };
  try {
    const raw = localStorage.getItem(PREFERENCES_KEY);
    if (!raw) return fallback;
    const value = JSON.parse(raw);
    if (!isRecord(value)) return fallback;
    const panels = isRecord(value.panels) ? value.panels : {};
    return {
      density: preferenceValue(value.density, fallback.density, ["compact", "comfortable"]),
      theme: preferenceValue(value.theme, fallback.theme, ["system", "light", "dim"]),
      panels: {
        runSummary: panels.runSummary !== false,
        attention: panels.attention !== false,
        activity: panels.activity !== false,
      },
    };
  } catch {
    return fallback;
  }
}

function savePreferences(next) {
  state.preferences = {
    density: preferenceValue(next.density, DEFAULT_PREFERENCES.density, ["compact", "comfortable"]),
    theme: preferenceValue(next.theme, DEFAULT_PREFERENCES.theme, ["system", "light", "dim"]),
    panels: {
      runSummary: next.panels?.runSummary !== false,
      attention: next.panels?.attention !== false,
      activity: next.panels?.activity !== false,
    },
  };
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(state.preferences));
  } catch {
    toast("Preferences could not be saved on this device");
  }
  applyPreferences();
  state.moduleSignatures.delete("more");
  if (state.route === "work") renderWork();
}

function applyPreferences() {
  const preferences = state.preferences ?? readPreferences();
  state.preferences = preferences;
  const root = document.documentElement;
  root.dataset.density = preferences.density;
  root.dataset.theme = preferences.theme;
  if (state.themeMediaQuery === undefined && typeof globalThis.matchMedia === "function") {
    state.themeMediaQuery = globalThis.matchMedia("(prefers-color-scheme: dark)");
    state.themeMediaQuery.addEventListener("change", syncThemeColorMeta);
  }
  syncThemeColorMeta();
}

function syncThemeColorMeta() {
  const themeColor = getComputedStyle(document.documentElement).getPropertyValue("--paper").trim();
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  if (themeColorMeta && themeColor !== "") themeColorMeta.setAttribute("content", themeColor);
}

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

async function handleAuthorizationRequired(status = 401) {
  if (state.identity === undefined) return;
  state.identity = undefined;
  state.snapshot = undefined;
  state.connected = false;
  state.eventRevision = 0;
  state.onboardingController?.destroy?.();
  state.onboardingController = undefined;
  try {
    await databaseDelete("state", "identity");
  } catch {
    toast("This device lost access, but its local pairing state could not be cleared");
  }
  if (elements.app) elements.app.hidden = true;
  if (elements.pairing) elements.pairing.hidden = true;
  if (elements.unpaired) elements.unpaired.hidden = false;
  mountOnboardingGate();
  globalThis.dispatchEvent?.(
    new CustomEvent("sypi:auth-required", { detail: { status, reason: "device-revoked" } }),
  );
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
    if (response.status === 401) {
      await handleAuthorizationRequired(response.status);
      throw new Error("device authorization is no longer valid");
    }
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

const offlineQueueFlusher = createSerializedQueueFlusher({
  list: () => databaseAll("queue"),
  send: (item) => request(item.path, { method: item.method, body: item.body }),
  remove: (id) => databaseDelete("queue", id),
});

function flushQueue() {
  return offlineQueueFlusher.flush();
}

function modelCatalogForCurrentSession() {
  const sessionId = state.snapshot?.session?.id;
  return sessionId !== undefined &&
    state.modelCatalog !== undefined &&
    modelCatalogMatchesSession(state.modelCatalog, sessionId)
    ? state.modelCatalog
    : undefined;
}

function activeModelRecord(catalog) {
  const active = catalog?.active;
  if (!active) return undefined;
  return modelFor(catalog, active.provider, active.id);
}

function modelControlText() {
  const catalog = modelCatalogForCurrentSession();
  if (state.modelCatalogStatus === "loading" && catalog === undefined) return "Loading model";
  if (state.modelCatalogStatus === "error" && catalog === undefined) return "Models unavailable";
  const model = catalog ? activeModelRecord(catalog) : undefined;
  if (model) return model.name;
  if (catalog?.active) return catalog.active.id;
  return "Choose a model";
}

function renderModelControl() {
  const button = elements.modelButton;
  const name = elements.modelName;
  if (!button || !name) return;
  const catalog = modelCatalogForCurrentSession();
  const providerName = catalog?.active
    ? catalog.providers.find((provider) => provider.id === catalog.active?.provider)?.name
    : undefined;
  const label = modelControlText();
  name.textContent = label;
  button.disabled = state.modelSelectionInFlight;
  button.setAttribute(
    "aria-label",
    providerName
      ? `Current model: ${providerName}, ${label}. Choose a model`
      : `${label}. Choose a model`,
  );
  button.dataset.state = state.modelCatalogStatus;
}

function modelProviderReason(provider) {
  if (!provider.configured) return "Configure on host";
  if (!provider.available) return "Unavailable on host";
  return "Available";
}

function modelOptionMarkup(provider, model, active) {
  const selectable = provider.configured && provider.available && model.available;
  const selected = active?.provider === provider.id && active.id === model.id;
  const reason = selected
    ? "Current"
    : selectable
      ? modelInputLabel(model.input)
      : model.available
        ? modelProviderReason(provider)
        : "Unavailable on host";
  return `<button class="model-option" type="button"${selected ? ' aria-current="true"' : ""} ${
    selectable ? "" : "disabled"
  } data-model-provider="${escapeHtml(provider.id)}" data-model-id="${escapeHtml(model.id)}"><span class="model-option-copy"><span class="model-option-name">${escapeHtml(model.name)}</span><span class="model-option-id">${escapeHtml(model.id)}</span></span><span class="model-option-meta${selected ? " current" : ""}">${escapeHtml(reason)}</span></button>`;
}

const MODEL_RENDER_LIMIT = 240;

function limitedModelProviders(providers) {
  let total = 0;
  let visible = 0;
  const limited = [];
  for (const provider of providers) {
    total += provider.models.length;
    if (visible >= MODEL_RENDER_LIMIT) continue;
    const models = provider.models.slice(0, MODEL_RENDER_LIMIT - visible);
    if (models.length > 0) limited.push({ ...provider, models });
    visible += models.length;
  }
  return { providers: limited, total, truncated: total > visible };
}

function activeModelOutsideProviders(catalog, providers) {
  const active = catalog.active;
  if (!active) return undefined;
  const visible = providers.some(
    (provider) =>
      provider.id === active.provider && provider.models.some((model) => model.id === active.id),
  );
  if (visible) return undefined;
  const provider = catalog.providers.find((candidate) => candidate.id === active.provider);
  const model = provider?.models.find((candidate) => candidate.id === active.id);
  return { provider, model };
}

function renderModelList() {
  const target = elements.modelList;
  if (!target) return;
  const catalog = modelCatalogForCurrentSession();
  if (!catalog) {
    target.innerHTML =
      state.modelCatalogStatus === "loading"
        ? '<p class="model-empty">Reading models configured on the host…</p>'
        : '<p class="model-empty">Models are not available yet.</p>';
    return;
  }
  const filtered = filterModelCatalog(catalog, state.modelFilter);
  const limited = limitedModelProviders(filtered);
  const providers = limited.providers;
  const activeOutside = activeModelOutsideProviders(catalog, providers);
  const currentMarkup = activeOutside?.model
    ? `<div class="model-current"><span class="model-current-label">Current model</span><strong>${escapeHtml(activeOutside.model.name)}</strong><span>${escapeHtml(activeOutside.provider?.name ?? activeOutside.model.provider)} · ${escapeHtml(activeOutside.model.id)}</span></div>`
    : "";
  if (providers.length === 0) {
    target.innerHTML = `${currentMarkup}${
      catalog.providers.length === 0
        ? '<p class="model-empty">No models are exposed by this host.</p>'
        : '<p class="model-empty">No models match that search.</p>'
    }`;
    return;
  }
  const active = catalog.active;
  target.innerHTML = `${currentMarkup}${
    limited.truncated
      ? `<p class="model-truncation">Showing ${MODEL_RENDER_LIMIT} of ${limited.total} matching models. Search to narrow the list.</p>`
      : ""
  }${providers
    .map(
      (provider) =>
        `<section class="model-provider" aria-label="${escapeHtml(provider.name)} models"><div class="model-provider-head"><h3>${escapeHtml(provider.name)}</h3><span class="model-provider-status ${provider.configured && provider.available ? "ready" : "muted"}">${escapeHtml(modelProviderReason(provider))}</span></div><div class="model-provider-options">${provider.models
          .map((model) => modelOptionMarkup(provider, model, active))
          .join("")}</div></section>`,
    )
    .join("")}`;
}

function renderModelPicker() {
  renderModelControl();
  const status = elements.modelStatus;
  if (status) {
    const catalog = modelCatalogForCurrentSession();
    if (state.modelSelectionError) status.textContent = state.modelSelectionError;
    else if (state.modelCatalogStatus === "loading" && catalog === undefined)
      status.textContent = "Reading the host model catalog";
    else if (state.modelCatalogStatus === "error" && catalog === undefined)
      status.textContent = "The model catalog could not be loaded. Try again.";
    else if (catalog) {
      const count = catalog.providers.reduce(
        (total, provider) => total + provider.models.length,
        0,
      );
      const matching = filterModelCatalog(catalog, state.modelFilter).reduce(
        (total, provider) => total + provider.models.length,
        0,
      );
      status.textContent = `${catalog.providers.length} ${catalog.providers.length === 1 ? "provider" : "providers"} · ${count} ${count === 1 ? "model" : "models"}${matching > MODEL_RENDER_LIMIT ? " · Search to narrow" : ""}`;
    } else status.textContent = "Models configured on the private host";
    status.dataset.state = state.modelSelectionError ? "error" : state.modelCatalogStatus;
  }
  if (elements.modelRetry) {
    elements.modelRetry.hidden = state.modelCatalogStatus !== "error";
    elements.modelRetry.disabled = state.modelSelectionInFlight;
  }
  if (
    elements.modelFilter instanceof HTMLInputElement &&
    document.activeElement !== elements.modelFilter
  )
    elements.modelFilter.value = state.modelFilter;
  renderModelList();
}

async function loadModelCatalog(force = false) {
  const sessionId = state.snapshot?.session?.id;
  if (!sessionId) return;
  if (
    !force &&
    state.modelCatalogSessionId === sessionId &&
    (state.modelCatalogStatus === "ready" || state.modelCatalogStatus === "error") &&
    (state.modelCatalog === undefined ||
      modelCatalogMatchesActive(state.modelCatalog, state.snapshot?.session?.model))
  ) {
    renderModelControl();
    return;
  }
  if (state.modelCatalogRequest && state.modelCatalogSessionId === sessionId) {
    await state.modelCatalogRequest;
    return;
  }
  state.modelCatalogSessionId = sessionId;
  state.modelCatalogStatus = "loading";
  state.modelSelectionError = undefined;
  renderModelPicker();
  const pending = request("api/models")
    .then((payload) => {
      const catalog = normalizeModelCatalog(payload);
      if (state.snapshot?.session?.id !== sessionId) return undefined;
      if (!modelCatalogMatchesSession(catalog, sessionId)) {
        state.modelCatalog = undefined;
        state.modelCatalogStatus = "error";
        return undefined;
      }
      state.modelCatalog = catalog;
      state.modelCatalogStatus = "ready";
      return undefined;
    })
    .catch(() => {
      if (state.snapshot?.session?.id !== sessionId) return undefined;
      state.modelCatalogStatus = "error";
      return undefined;
    })
    .finally(() => {
      if (state.modelCatalogSessionId === sessionId) state.modelCatalogRequest = undefined;
      renderModelPicker();
    });
  state.modelCatalogRequest = pending;
  await pending;
}

function modelSelectionFailure(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (/session changed|stale/iu.test(message))
    return "Session changed on host. Models were refreshed.";
  if (/not configured|configure on host/iu.test(message))
    return "Configure this provider on the host to use it.";
  if (/not available|unavailable on host/iu.test(message))
    return "This model is unavailable on the host.";
  return "Model selection failed. Try again.";
}

async function selectModel(provider, id) {
  const sessionId = state.snapshot?.session?.id;
  const catalog = modelCatalogForCurrentSession();
  const providerRecord = catalog?.providers.find((candidate) => candidate.id === provider);
  const model = catalog ? modelFor(catalog, provider, id) : undefined;
  if (
    !sessionId ||
    !providerRecord ||
    !model ||
    !providerRecord.configured ||
    !providerRecord.available ||
    !model.available
  )
    return;
  if (state.modelSelectionInFlight) return;
  state.modelSelectionInFlight = true;
  state.modelSelectionError = undefined;
  renderModelPicker();
  try {
    const result = await request("api/models/select", {
      method: "POST",
      body: { sessionId, provider, id },
    });
    const active = isRecord(result?.active) ? result.active : undefined;
    if (
      result?.sessionId !== sessionId ||
      state.snapshot?.session?.id !== sessionId ||
      active?.provider !== provider ||
      active?.id !== id
    ) {
      throw new Error("model selection response was stale");
    }
    state.modelCatalog = { ...catalog, active: { provider, id } };
    state.modelCatalogStatus = "ready";
    closeAccessibleDialog(elements.modelDialog);
    renderModelControl();
    toast(`${model.name} is now active`);
  } catch (error) {
    state.modelSelectionError = modelSelectionFailure(error);
    if (/session changed|stale/iu.test(error instanceof Error ? error.message : String(error))) {
      await refresh("model-selection-stale");
      await loadModelCatalog(true);
    }
    renderModelPicker();
  } finally {
    state.modelSelectionInFlight = false;
    renderModelPicker();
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

function invalidateMessageProjection() {
  invalidateSessionMessageProjection(activeSessionState());
}

function invalidateSessionMessageProjection(session) {
  session.messageProjectionRevision += 1;
}

function messageEntryEquivalent(left, right) {
  if (left === right) return true;
  if (!isRecord(left) || !isRecord(right) || left.type !== right.type || left.id !== right.id)
    return false;
  if (left.type === "message" && isRecord(left.message) && isRecord(right.message)) {
    return (
      left.message.role === right.message.role &&
      contentText(left.message.content) === contentText(right.message.content) &&
      left.message.errorMessage === right.message.errorMessage &&
      left.message.stopReason === right.message.stopReason
    );
  }
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function remoteMessages() {
  if (state.remoteMessageRowsSource !== state.loadedEntries) {
    state.remoteMessageRows = state.loadedEntries
      .filter((entry) => isRecord(entry) && entry.type === "message" && isRecord(entry.message))
      .map((entry, index) => ({
        ...entry,
        messageKey: String(entry.id ?? entry.message.id ?? `message-${index}`),
        role: entry.message.role ?? "assistant",
        text: contentText(entry.message.content),
        errorMessage:
          typeof entry.message.errorMessage === "string" ? entry.message.errorMessage : undefined,
        stopReason:
          typeof entry.message.stopReason === "string" ? entry.message.stopReason : undefined,
      }));
    state.remoteMessageRowsSource = state.loadedEntries;
  }
  const baseRows = state.remoteMessageRows ?? [];
  if (state.eventMessages.size === 0 && (!state.streamMessage || !state.streamMessageKey))
    return baseRows;
  const rows = [...baseRows];
  const withFailures = overlayEventMessages(rows, state.eventMessages, (messageKey, message) => ({
    type: "message",
    id: messageKey,
    message,
    messageKey,
    role: message.role ?? "assistant",
    text: contentText(message.content),
    errorMessage: typeof message.errorMessage === "string" ? message.errorMessage : undefined,
    stopReason: typeof message.stopReason === "string" ? message.stopReason : undefined,
  }));
  if (!state.streamMessage || !state.streamMessageKey) return withFailures;
  return overlayEventMessages(
    withFailures,
    new Map([[state.streamMessageKey, state.streamMessage]]),
    (messageKey, message) => ({
      type: "message",
      id: messageKey,
      message,
      messageKey,
      role: message.role ?? "assistant",
      transient: true,
      text: contentText(message.content),
      errorMessage: typeof message.errorMessage === "string" ? message.errorMessage : undefined,
      stopReason: typeof message.stopReason === "string" ? message.stopReason : undefined,
    }),
  );
}

function baselineIds() {
  return new Set(remoteMessages().map((message) => message.messageKey));
}

function sendStateForMessage(message) {
  for (const send of state.sendStates.values()) {
    if (
      send.remoteMessageKey === message.messageKey ||
      send.assistantMessageKey === message.messageKey
    )
      return send;
  }
  return undefined;
}

function restoreFailedSendDraft(session, send) {
  const draft = consumeFailedSendDraft(send);
  if (draft === undefined) return false;
  session.composerDraft = draft.content;
  session.attachments = draft.attachments.map((attachment) => ({ ...attachment }));
  const controller = uploadControllerStore.get(session.id);
  controller?.restore?.(draft.attachments);
  if (!isActiveSession(session.id)) return true;
  state.composerDraft = draft.content;
  state.attachments = draft.attachments.map((attachment) => ({ ...attachment }));
  state.transcriptSignature = "";
  return true;
}

function restoreFailedSendDrafts(session) {
  let restored = false;
  for (const send of session.sendStates.values()) {
    if (restoreFailedSendDraft(session, send)) restored = true;
  }
  return restored;
}

function messages() {
  if (
    state.messageProjectionSource === state.loadedEntries &&
    state.messageProjectionCacheRevision === state.messageProjectionRevision &&
    state.messageProjection
  )
    return state.messageProjection;
  const remote = remoteMessages();
  reconcileSendStates(state.sendStates, remote);
  restoreFailedSendDrafts(activeSessionState());
  markSessionRead(activeSessionState());
  const optimistic = [...state.sendStates.values()]
    .filter((send) => send.remoteMessageKey === undefined && send.status !== "failed")
    .map((send) => ({
      id: send.localMessageKey,
      messageKey: send.localMessageKey,
      role: "user",
      text: send.content,
      local: true,
      sendState: send,
    }));
  const mapped = remote.map((message) => ({ ...message, sendState: sendStateForMessage(message) }));
  const deferredFailures = mapped.filter(
    (message) =>
      message.role === "assistant" &&
      failureForMessage(message) !== undefined &&
      message.sendState?.remoteMessageKey === undefined,
  );
  const projection = mapped
    .filter((message) => !deferredFailures.includes(message))
    .concat(optimistic, deferredFailures);
  state.messageProjection = projection;
  state.messageProjectionSource = state.loadedEntries;
  state.messageProjectionCacheRevision = state.messageProjectionRevision;
  return projection;
}

function textPreview(value, fallback = "") {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return fallback;
  if (Array.isArray(value)) return contentText(value);
  try {
    return JSON.stringify(value);
  } catch {
    return fallback;
  }
}

function entryTime(value) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(date);
}

function workTranscriptEntries() {
  const rows = [];
  const knownKeys = new Set();
  const add = (row) => {
    if (knownKeys.has(row.key)) return;
    knownKeys.add(row.key);
    rows.push(row);
  };
  for (const [index, entry] of state.loadedEntries.entries()) {
    if (!isRecord(entry)) continue;
    const key = String(entry.id ?? `${entry.type}-${index}`);
    const timestamp = entryTime(entry.timestamp);
    if (entry.type === "message" && isRecord(entry.message)) {
      const message = entry.message;
      const role = typeof message.role === "string" ? message.role : "assistant";
      const text = textPreview(message.content);
      const messageRow = {
        key,
        kind:
          role === "user"
            ? "user"
            : role === "toolResult" || role === "bashExecution"
              ? "tool"
              : role === "custom"
                ? "event"
                : "assistant",
        role,
        title: role === "toolResult" ? "tool result" : role,
        text,
        timestamp,
        message,
        sendState: sendStateForMessage({ messageKey: key, role, text }),
        transient: false,
      };
      if (role === "bashExecution") {
        messageRow.title = "shell";
        messageRow.text = [
          typeof message.command === "string" ? `$ ${message.command}` : "",
          typeof message.output === "string" ? message.output : "",
        ]
          .filter((part) => part !== "")
          .join("\n");
      }
      if (role === "custom" && typeof message.customType === "string")
        messageRow.title = message.customType;
      add(messageRow);
      continue;
    }
    if (entry.type === "compaction" || entry.type === "branch_summary") {
      const summary = typeof entry.summary === "string" ? entry.summary : "";
      add({
        key,
        kind: "compaction",
        role: "system",
        title: entry.type === "compaction" ? "compaction" : "branch summary",
        text: summary,
        detail:
          typeof entry.tokensBefore === "number"
            ? `${entry.tokensBefore.toLocaleString()} tokens before compaction`
            : "conversation context regrouped",
        timestamp,
        entry,
      });
      continue;
    }
    if (entry.type === "custom_message" && entry.display !== false) {
      add({
        key,
        kind: "event",
        role: "event",
        title: typeof entry.customType === "string" ? entry.customType : "extension",
        text: textPreview(entry.content),
        timestamp,
        entry,
      });
      continue;
    }
    if (
      entry.type === "model_change" ||
      entry.type === "retry" ||
      entry.type === "thinking_level_change"
    ) {
      const title =
        entry.type === "model_change" ? "model" : entry.type === "retry" ? "retry" : "thinking";
      const detail =
        entry.type === "model_change"
          ? `${textPreview(entry.provider, "provider")}/${textPreview(entry.modelId, "model")}`
          : entry.type === "retry"
            ? `attempt ${textPreview(entry.attempt, "?")} · ${textPreview(entry.outcome, "pending")}`
            : textPreview(entry.thinkingLevel, "level changed");
      add({ key, kind: "event", role: "system", title, text: detail, timestamp, entry });
    }
  }
  for (const message of messages()) {
    if (!message.local && message.transient !== true && failureForMessage(message) === undefined)
      continue;
    const key = String(message.messageKey ?? message.id ?? `message-${rows.length}`);
    add({
      key,
      kind: message.role === "user" ? "user" : "assistant",
      role: message.role,
      title: message.role,
      text: message.text,
      timestamp: "",
      message,
      sendState: message.sendState,
      transient: message.transient === true,
      local: message.local === true,
    });
  }
  for (const activity of state.liveActivity.values()) {
    add({
      key: `activity-${activity.id}`,
      kind: "tool",
      role: "tool",
      title: activity.toolName || "tool",
      text: activityPreview(activity.preview),
      detail: activity.status,
      timestamp: "",
      live: true,
    });
  }
  for (const decision of state.snapshot?.pendingDecisions ?? []) {
    if (!isRecord(decision)) continue;
    const key =
      typeof decision.id === "string" ? `decision-${decision.id}` : `decision-${rows.length}`;
    add({
      key,
      kind: "decision",
      role: "decision",
      title: typeof decision.agentName === "string" ? decision.agentName : "agent",
      text: typeof decision.prompt === "string" ? decision.prompt : "waiting for input",
      detail: typeof decision.kind === "string" ? decision.kind : "decision",
      timestamp: "",
      decision,
    });
  }
  return rows;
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
    if (!isRecord(entry)) continue;
    if (entry.type === "compaction" && typeof entry.summary === "string") {
      rows.push({ id: entry.id, title: "Context summary", text: entry.summary, type: "markdown" });
    }
  }
  return rows.toReversed();
}

function currentAgents() {
  const id = state.snapshot?.session?.id;
  const found = (Array.isArray(state.snapshot?.agents) ? state.snapshot.agents : []).find(
    (snapshot) => snapshot.sessionId === id,
  );
  return {
    records: Array.isArray(found?.records) ? found.records : [],
    availableAgents: Array.isArray(found?.availableAgents) ? found.availableAgents : [],
  };
}

function viewHeading(eyebrow, title, action = "") {
  return `<header class="view-head"><div><h1>${escapeHtml(title)}</h1><p class="eyebrow">${escapeHtml(eyebrow)}</p></div>${action}</header>`;
}

function emptyState(_mark, title, copy) {
  return `<div class="empty"><div><h2>${escapeHtml(title)}</h2><p class="subtle">${escapeHtml(copy)}</p></div></div>`;
}

function projectTabs(active) {
  const tabs = PROJECT_TABS.filter(
    ([route]) => route === "terminal" || capabilityValue(routeCapability(`project:${route}`)),
  );
  return `<nav class="local-tabs" aria-label="Project views">${tabs
    .map(
      ([route, label]) =>
        `<a href="#project/${route}" ${active === route ? 'aria-current="page"' : ""}>${escapeHtml(label)}</a>`,
    )
    .join("")}</nav>`;
}

function capabilityValue(name) {
  if (!name) return true;
  const capabilities = state.snapshot?.capabilities;
  if (!isRecord(capabilities) || !(name in capabilities)) return true;
  return capabilities[name] !== false;
}

function routeModuleId() {
  if (state.route === "project") return `project:${state.projectTab}`;
  return state.route;
}

function routeCapability(route) {
  if (route === "runs") return "multiAgent";
  if (route === "project:terminal") return "terminal";
  if (route === "project:files") return "fileEditor";
  if (route === "project:changes") return "diffs";
  return undefined;
}

function moduleContext(root) {
  return {
    root,
    snapshot: state.snapshot,
    capabilities: state.snapshot?.capabilities ?? {},
    state,
    request,
    toast,
    markdown,
    escapeHtml,
    registerModule,
    registerAction,
  };
}

function normalizedModule(value) {
  if (!isRecord(value)) return undefined;
  const candidate = isRecord(value.default) ? value.default : value;
  if (typeof candidate.id !== "string" || candidate.id.trim() === "") return undefined;
  if (
    typeof candidate.route !== "string" &&
    typeof candidate.surface !== "string" &&
    typeof candidate.matches !== "function" &&
    typeof candidate.mount !== "function"
  )
    return undefined;
  return typeof candidate.route === "string" || typeof candidate.surface === "string"
    ? candidate
    : { ...candidate, surface: "work" };
}

function registerModule(value) {
  const module = normalizedModule(value);
  if (!module) return false;
  state.moduleRegistry.set(module.id, module);
  if (state.activeModuleId === module.id) {
    state.moduleSignatures.delete(module.id);
    render();
  }
  return true;
}

function registerAction(value) {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.run !== "function")
    return false;
  const registry = globalThis.SyPiRemoteActions;
  if (!Array.isArray(registry)) return false;
  const existing = registry.findIndex((action) => isRecord(action) && action.id === value.id);
  if (existing === -1) registry.push(value);
  else registry[existing] = value;
  return true;
}

async function runRegisteredAction(id, payload) {
  const actions = Array.isArray(globalThis.SyPiRemoteActions) ? globalThis.SyPiRemoteActions : [];
  const action = actions.find((candidate) => isRecord(candidate) && candidate.id === id);
  if (!action || typeof action.run !== "function") return false;
  try {
    await action.run({ ...moduleContext(moduleContent()), payload });
    return true;
  } catch (error) {
    toast(error instanceof Error ? error.message : "Action failed");
    return false;
  }
}

function localStorageAdapter() {
  return {
    get(key) {
      try {
        return localStorage.getItem(`sypi-remote.${key}`);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(`sypi-remote.${key}`, String(value));
        return true;
      } catch {
        return false;
      }
    },
    remove(key) {
      try {
        localStorage.removeItem(`sypi-remote.${key}`);
        return true;
      } catch {
        return false;
      }
    },
    getItem(key) {
      return this.get(key);
    },
    setItem(key, value) {
      return this.set(key, value);
    },
    removeItem(key) {
      return this.remove(key);
    },
  };
}

function installRemoteRegistry() {
  const current = isRecord(globalThis.SyPiRemote) ? globalThis.SyPiRemote : {};
  current.registerModule = registerModule;
  current.registerAction = registerAction;
  current.moduleContext = moduleContext;
  globalThis.SyPiRemote = current;
  if (!Array.isArray(globalThis.SyPiRemoteActions)) globalThis.SyPiRemoteActions = [];
  const registries = [
    globalThis.SyPiRemoteModules,
    isRecord(current) ? current.modules : undefined,
  ];
  for (const registry of registries) {
    if (!Array.isArray(registry)) continue;
    for (const value of registry) registerModule(value);
  }
}

function registerBuiltinModules() {
  const builtins = [
    { id: "work", route: "work", update: () => renderWork() },
    { id: "runs", route: "runs", capability: "multiAgent", update: () => renderAgents() },
    {
      id: "project:changes",
      route: "project:changes",
      capability: "diffs",
      update: () => void showDiff(),
    },
    {
      id: "project:files",
      route: "project:files",
      capability: "fileEditor",
      update: () => void renderFiles(),
    },
    { id: "project:artifacts", route: "project:artifacts", update: () => renderArtifacts() },
    {
      id: "project:terminal",
      route: "project:terminal",
      update: () => renderTerminal(),
    },
    { id: "more", route: "more", update: () => renderSettings() },
  ];
  for (const module of builtins) registerModule(module);
}

function moduleForRoute(moduleId) {
  const builtin = state.moduleRegistry.get(moduleId);
  if (builtin) return builtin;
  for (const module of state.moduleRegistry.values()) {
    if (
      module.route === moduleId ||
      (typeof module.matches === "function" && module.matches(moduleId, state))
    )
      return module;
  }
  return undefined;
}

function moduleRoot(moduleId) {
  if (moduleId === "work") {
    if (!state.workView) state.workView = createWorkView();
    return state.workView;
  }
  const cached = state.moduleRoots.get(moduleId);
  if (cached) return cached;
  const root = document.createElement("div");
  root.className = "module-root";
  root.dataset.module = moduleId;
  state.moduleRoots.set(moduleId, root);
  return root;
}

function moduleContent() {
  return state.activeModuleRoot ?? elements.content;
}

function moduleFallback(root, module, reason) {
  if (root.dataset.fallbackReason === reason) return;
  root.dataset.fallbackReason = reason;
  root.replaceChildren();
  const fallback = module?.fallback;
  if (typeof fallback === "function") {
    try {
      const result = fallback(moduleContext(root), reason);
      if (result instanceof Node) root.append(result);
      else if (typeof result === "string") root.innerHTML = result;
      else if (result && typeof result.then === "function") {
        void result
          .then((resolved) => {
            if (!root.isConnected) return undefined;
            if (resolved instanceof Node) root.replaceChildren(resolved);
            else if (typeof resolved === "string") root.innerHTML = resolved;
            return undefined;
          })
          .catch((error) =>
            toast(error instanceof Error ? error.message : "Module fallback failed"),
          );
      }
      return;
    } catch (error) {
      toast(error instanceof Error ? error.message : "Module fallback failed");
    }
  }
  root.innerHTML = `${viewHeading("Optional surface", "Unavailable")}${emptyState("", "This view is unavailable", reason)}`;
}

async function mountModule(module, root) {
  if (state.mountedModules.has(module.id)) return;
  try {
    const mounted =
      typeof module.mount === "function" ? await module.mount(moduleContext(root)) : undefined;
    if (mounted instanceof Node && mounted !== root && !mounted.isConnected) root.append(mounted);
    state.mountedModules.set(module.id, typeof mounted === "function" ? mounted : undefined);
  } catch (error) {
    state.mountedModules.set(module.id, undefined);
    moduleFallback(
      root,
      module,
      error instanceof Error ? error.message : "Module could not be mounted",
    );
  }
}

async function updateActiveModule(module, root) {
  if (!module) {
    moduleFallback(root, undefined, "No module is installed for this view");
    return;
  }
  const capability = module.capability ?? routeCapability(routeModuleId());
  if (!capabilityValue(capability)) {
    moduleFallback(root, module, `This view needs the ${capability} capability`);
    return;
  }
  delete root.dataset.fallbackReason;
  await mountModule(module, root);
  const update = module.update ?? module.render;
  if (typeof update !== "function") return;
  try {
    await update(moduleContext(root));
  } catch (error) {
    moduleFallback(
      root,
      module,
      error instanceof Error ? error.message : "Module could not be updated",
    );
  }
}

function extensionManifest() {
  const capabilities = state.snapshot?.capabilities;
  if (isRecord(capabilities) && isRecord(capabilities.manifest)) return capabilities.manifest;
  if (Array.isArray(state.snapshot?.extensions)) return { extensions: state.snapshot.extensions };
  return { modules: [] };
}

async function dispatchModuleAction(action) {
  const value = isRecord(action) ? action : { action };
  const module = typeof value.module === "string" ? value.module : undefined;
  const actionId = typeof value.action === "string" ? value.action : undefined;
  const actionName = typeof value.id === "string" ? value.id : undefined;
  const namedAction = actionName ?? (module ? undefined : actionId);
  const parsed = namedAction?.lastIndexOf(".") ?? -1;
  const parsedModule = parsed > 0 ? namedAction.slice(0, parsed) : undefined;
  const parsedAction = parsed > 0 ? namedAction.slice(parsed + 1) : namedAction;
  if (module && actionId) {
    try {
      await request("api/capabilities/invoke", {
        method: "POST",
        body: { module, action: actionId, input: value.input ?? value.values },
      });
      await refresh("capability");
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "Capability action failed");
      return false;
    }
  }
  if (parsedModule && parsedAction) {
    try {
      await request("api/capabilities/invoke", {
        method: "POST",
        body: { module: parsedModule, action: parsedAction, input: value.input ?? value.values },
      });
      await refresh("capability");
      return true;
    } catch (error) {
      toast(error instanceof Error ? error.message : "Capability action failed");
      return false;
    }
  }
  if (actionId && !module) return runRegisteredAction(actionId, value.input ?? value.values);
  if (typeof action === "string") return runRegisteredAction(action);
  return false;
}

function extensionMountTarget() {
  if (!state.workView) state.workView = createWorkView();
  return state.workView.querySelector("#extension-slot");
}

function actionMountTarget() {
  if (!state.workView) state.workView = createWorkView();
  return state.workView.querySelector("#action-slot");
}

async function renderExtensionModules(root) {
  const slot = root.querySelector("#extension-slot");
  if (!slot) return;
  if (state.extensionController?.update) {
    const manifest = extensionManifest();
    let signature = "";
    try {
      signature = JSON.stringify(manifest);
    } catch {
      signature = "manifest-unserializable";
    }
    if (signature !== state.extensionManifestSignature) {
      state.extensionManifestSignature = signature;
      try {
        await state.extensionController.update(manifest);
      } catch (error) {
        toast(error instanceof Error ? error.message : "Extension views could not update");
      }
    }
    return;
  }
  const modules = [...state.moduleRegistry.values()].filter(
    (module) => module.id !== "work" && (module.route === "work" || module.surface === "work"),
  );
  if (modules.length === 0) {
    const manifest = extensionManifest();
    const declared = isRecord(manifest) ? (manifest.extensions ?? manifest.modules) : undefined;
    const fallback =
      Array.isArray(declared) && declared.length > 0
        ? "Enabled extension views are unavailable on this browser."
        : "";
    if (slot.dataset.fallback !== fallback) {
      slot.dataset.fallback = fallback;
      slot.innerHTML = fallback ? `<p class="subtle">${escapeHtml(fallback)}</p>` : "";
    }
    return;
  }
  slot.dataset.fallback = "";
  const activeIds = new Set(modules.map((module) => module.id));
  for (const child of Array.from(slot.children)) {
    if (!activeIds.has(child.dataset.extensionModule)) child.remove();
  }
  for (const module of modules) {
    let child = [...slot.children].find(
      (candidate) => candidate.dataset.extensionModule === module.id,
    );
    if (!child) {
      child = document.createElement("section");
      child.className = "extension-module";
      child.dataset.extensionModule = module.id;
      slot.append(child);
    }
    if (!capabilityValue(module.capability)) {
      moduleFallback(child, module, `This view needs the ${module.capability} capability`);
      continue;
    }
    await mountModule(module, child);
    const update = module.update ?? module.render;
    if (typeof update === "function") {
      try {
        await update(moduleContext(child));
      } catch (error) {
        moduleFallback(
          child,
          module,
          error instanceof Error ? error.message : "Extension view failed",
        );
      }
    }
  }
}

async function loadOptionalModules() {
  if (state.optionalModulesPromise) return state.optionalModulesPromise;
  state.optionalModulesPromise = Promise.allSettled(
    OPTIONAL_MODULES.map((path) => import(path)),
  ).then(async (results) => {
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      const loaded = result.value;
      const values = [];
      let handled = false;
      if (typeof loaded?.createDiffViewer === "function") {
        handled = true;
        state.diffFactory = loaded.createDiffViewer;
        state.moduleSignatures.delete("project:changes");
      }
      if (Array.isArray(loaded?.modules)) values.push(...loaded.modules);
      if (Array.isArray(loaded?.actions)) {
        for (const action of loaded.actions) registerAction(action);
      }
      if (typeof loaded?.createActionController === "function") {
        handled = true;
        try {
          const controller = loaded.createActionController({
            root: actionMountTarget(),
            composer: () => state.workView?.querySelector("#composer"),
            eventTarget: window,
            online: navigator.onLine,
            connected: state.connected,
            getLastAssistantMessage: () => {
              const transcript = messages();
              for (let index = transcript.length - 1; index >= 0; index -= 1) {
                if (transcript[index].role === "assistant") return transcript[index];
              }
              return undefined;
            },
            onCopyLast: copyLastMessage,
            onPaste: pasteClipboard,
            onFiles: (files) => loadAttachmentFiles(Array.from(files)),
            onDictationStart: startVoiceInput,
            onSpeak: (message) => speak(contentText(message?.content ?? message)),
            onStopSpeaking: () => stopSpeaking(),
            onReconnect: () => refresh("action"),
            onStatus: ({ message }) => toast(message),
          });
          if (controller && typeof controller.mount === "function") {
            state.actionController = controller;
            state.actionMessageSignature = "";
            state.actionConnected = undefined;
            state.actionOnline = undefined;
          }
        } catch (error) {
          toast(error instanceof Error ? error.message : "Actions could not load");
        }
      }
      if (typeof loaded?.createExtensionViews === "function") {
        handled = true;
        try {
          const target = extensionMountTarget();
          const created = await loaded.createExtensionViews({
            mount: target,
            onAction: dispatchModuleAction,
            storage: localStorageAdapter(),
            storageKey: "sypi.remote.extension-views.v1",
          });
          if (created && typeof created.update === "function") state.extensionController = created;
        } catch (error) {
          toast(error instanceof Error ? error.message : "Extension views could not load");
        }
      }
      if (typeof loaded?.mountContentViewer === "function") {
        handled = true;
        const contentMount = loaded.mountContentViewer;
        state.contentViewerMount = contentMount;
        state.moduleSignatures.delete("project:artifacts");
        const remote = isRecord(globalThis.SyPiRemote) ? globalThis.SyPiRemote : {};
        remote.mountContentViewer = (target, options) => {
          if (!(target instanceof Element) || !isRecord(options) || options.content === undefined)
            return undefined;
          return contentMount(target, options);
        };
        globalThis.SyPiRemote = remote;
      }
      const preferenceApi =
        typeof loaded?.mountPreferences === "function"
          ? loaded
          : isRecord(loaded?.default) && typeof loaded.default.mountPreferences === "function"
            ? loaded.default
            : undefined;
      if (preferenceApi) {
        handled = true;
        state.preferencesModule = preferenceApi;
        state.moduleSignatures.delete("more");
      }
      if (typeof loaded?.createUploadController === "function") {
        handled = true;
        state.uploadFactory = loaded.createUploadController;
        if (state.workView) mountUploadModule(state.workView);
      }
      if (typeof loaded?.createInstallController === "function") {
        handled = true;
        state.installFactory = loaded.createInstallController;
        mountInstallController();
        mountPushController();
      }
      if (typeof loaded?.createPushController === "function") {
        handled = true;
        state.pushFactory = loaded.createPushController;
        mountPushController();
      }
      const onboardingApi =
        typeof loaded?.mountOnboarding === "function"
          ? loaded
          : isRecord(loaded?.default) && typeof loaded.default.mountOnboarding === "function"
            ? loaded.default
            : undefined;
      if (onboardingApi) {
        handled = true;
        state.onboardingModule = onboardingApi;
      }
      if (loaded?.SyPiContentViewer) {
        handled = true;
        const viewer = loaded.SyPiContentViewer;
        if (
          typeof viewer.mount === "function" &&
          state.snapshot?.capabilities?.contentViewer === true
        ) {
          values.push({ id: "content", route: "content", ...viewer });
        }
      }
      if (values.length === 0 && !handled) values.push(loaded?.default ?? loaded);
      for (const value of values) {
        if (typeof value === "function") {
          try {
            const created = await value({ registerModule, registerAction, moduleContext });
            if (Array.isArray(created)) for (const module of created) registerModule(module);
            else if (created) registerModule(created);
          } catch (error) {
            toast(error instanceof Error ? error.message : "Optional module could not load");
          }
        } else registerModule(value);
      }
    }
    if (state.snapshot) render();
    return undefined;
  });
  return state.optionalModulesPromise;
}

function mountOnboardingGate() {
  const mount = state.onboardingModule?.mountOnboarding;
  if (
    typeof mount !== "function" ||
    state.onboardingController ||
    state.identity ||
    pairingTicket ||
    !elements.unpaired
  )
    return;
  try {
    state.onboardingController = mount(elements.unpaired, {
      token: undefined,
      deviceName: navigator.platform || "browser",
      saveIdentity: async (identity) => {
        state.identity = identity;
        await databasePut("state", identity, "identity");
      },
      onPaired: async (identity) => {
        state.identity = identity;
        history.replaceState(null, "", `${location.pathname}${location.search}#work`);
        showApp();
      },
    });
  } catch (error) {
    toast(error instanceof Error ? error.message : "Onboarding could not load");
  }
}

function mountOnboardingPairing() {
  const mount = state.onboardingModule?.mountOnboarding;
  if (
    typeof mount !== "function" ||
    state.onboardingController ||
    !elements.pairing ||
    !/^[A-Za-z0-9_-]{16,256}$/u.test(pairingTicket)
  )
    return false;
  try {
    state.onboardingController = mount(elements.pairing, {
      token: pairingTicket || undefined,
      autoPair: false,
      deviceName: elements.deviceName?.value || navigator.platform || "browser",
      saveIdentity: async (identity) => {
        state.identity = identity;
        await databasePut("state", identity, "identity");
      },
      onPaired: async (identity) => {
        state.identity = identity;
        history.replaceState(null, "", `${location.pathname}${location.search}#work`);
        showApp();
      },
    });
    return true;
  } catch (error) {
    toast(error instanceof Error ? error.message : "Onboarding could not load");
    return false;
  }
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

function activityPreview(value) {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "working";
  try {
    return JSON.stringify(value);
  } catch {
    return "working";
  }
}

function renderLiveActivity(root) {
  const slot = root.querySelector("#live-activity-slot");
  if (!slot) return;
  const entries = [...state.liveActivity.values()].slice(-TRANSCRIPT_MAX_ACTIVITY);
  const markup =
    state.preferences?.panels.activity !== false && entries.length > 0
      ? `<details class="live-activity" open><summary>Live activity <span>${entries.length}</span></summary><div class="attention-list">${entries
          .map(
            (activity) =>
              `<div class="attention-row"><div><div class="row-title">${escapeHtml(activity.toolName || "Tool")}</div><div class="row-meta">${escapeHtml(activityPreview(activity.preview))}</div></div><span class="row-meta">${escapeHtml(activity.status)}</span></div>`,
          )
          .join("")}</div></details>`
      : "";
  if (slot.dataset.markup === markup) return;
  slot.dataset.markup = markup;
  slot.innerHTML = markup;
}

function renderActionController(root) {
  const target = root.querySelector("#action-slot");
  const controller = state.actionController;
  if (!target || !controller) return;
  if (target.dataset.mounted !== "true" && typeof controller.mount === "function") {
    try {
      controller.mount(target);
      target.dataset.mounted = "true";
    } catch (error) {
      state.actionController = undefined;
      toast(error instanceof Error ? error.message : "Actions could not mount");
      return;
    }
  }
  const signature = messages()
    .map((message) => `${message.id}:${message.text.length}:${message.text.slice(-24)}`)
    .join("|");
  if (signature !== state.actionMessageSignature && typeof controller.setMessages === "function") {
    try {
      controller.setMessages(messages());
      state.actionMessageSignature = signature;
    } catch (error) {
      toast(error instanceof Error ? error.message : "Actions could not update");
      return;
    }
  }
  if (state.actionConnected !== state.connected && typeof controller.setConnected === "function") {
    state.actionConnected = state.connected;
    try {
      controller.setConnected(state.connected);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Action connection status failed");
    }
  }
  const online = navigator.onLine;
  if (state.actionOnline !== online && typeof controller.setOnline === "function") {
    state.actionOnline = online;
    try {
      controller.setOnline(online);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Action network status failed");
    }
  }
}

function openCommandPalette() {
  const controller = state.actionController;
  if (controller && typeof controller.openPalette === "function") {
    controller.openPalette();
    return;
  }
  toast("commands: still loading");
}

function createWorkView() {
  const root = document.createElement("div");
  root.className = "work-view shell-frame";
  root.innerHTML = `<header class="view-head shell-header">
      <div class="shell-title">
        <span class="shell-prompt" aria-hidden="true">&gt;</span>
        <h1>Work</h1>
        <span id="shell-state" class="shell-state">idle</span>
      </div>
      <div class="work-head-actions">
        <span id="work-turn-status" class="work-turn-status">private session</span>
        <button id="work-command-entry" class="work-command-entry" type="button" aria-label="Open command palette">
          <span>commands</span><kbd>Ctrl K</kbd>
        </button>
      </div>
    </header>
    <div class="work-layout shell-layout">
      <section class="conversation-column shell-transcript-slot" data-shell-slot="transcript" aria-label="Session transcript">
        <div class="transcript-toolbar">
          <span class="transcript-session-label">session / <strong id="work-session-label">pending</strong></span>
          <div class="transcript-toolbar-actions">
            <span id="transcript-tail-status" class="transcript-tail-status">tail</span>
            <button id="transcript-follow" class="transcript-control" type="button">follow tail</button>
            <button id="transcript-copy-last" class="transcript-control" type="button">copy last</button>
          </div>
        </div>
        <button id="transcript-history" class="transcript-history" type="button" hidden>Earlier messages</button>
        <div id="work-empty" class="work-empty" hidden>
          <span class="work-empty-prompt" aria-hidden="true">&gt;</span>
          <div><strong>waiting for input</strong><span>Type a prompt below or use / for a command.</span></div>
        </div>
        <div id="transcript" class="transcript" role="log" aria-live="polite" aria-relevant="additions text" hidden></div>
        <button id="transcript-latest" class="transcript-history" type="button" hidden>Jump to latest</button>
        <div class="composer-slot" data-shell-slot="composer">
          <div class="composer-wrap">
            <div class="composer-label"><span>prompt</span><span id="composer-mode-label">enter to send</span></div>
            <div class="composer-mode-toggle" role="group" aria-label="Streaming delivery">
              <button type="button" class="composer-mode" data-delivery-mode="normal" aria-pressed="true">normal</button>
              <button type="button" class="composer-mode" data-delivery-mode="steer" aria-pressed="false">steer</button>
              <button type="button" class="composer-mode" data-delivery-mode="followUp" aria-pressed="false">follow-up</button>
            </div>
            <div id="send-status" class="send-status" role="status" aria-live="polite"></div>
            <textarea id="composer" data-sypi-composer class="composer" rows="2" placeholder="Type a prompt or /command" aria-label="Message SyPi" enterkeyhint="send" inputmode="text" autocapitalize="sentences">${escapeHtml(state.composerDraft)}</textarea>
            <div id="composer-slash-hint" class="composer-slash-hint" hidden>slash command ready · open commands to browse</div>
            <div id="upload-slot"></div>
            <div class="composer-actions">
              <div class="composer-tools">
                <button id="slash-command-button" type="button" aria-label="Insert slash command">/ command</button>
                <button id="copy-last-button" type="button" aria-label="Copy last assistant message">copy</button>
                <button id="paste-button" type="button" aria-label="Paste clipboard into message">paste</button>
                <details class="composer-more">
                  <summary aria-label="More message tools">more</summary>
                  <div class="composer-tools">
                    <button id="voice-button" type="button" aria-label="Dictate message">voice</button>
                    <button id="listen-last-button" type="button" aria-label="Listen to last assistant message">listen</button>
                  </div>
                </details>
              </div>
              <button id="send-button" class="primary" type="button">send</button>
            </div>
          </div>
        </div>
      </section>
      <aside class="operator-column shell-context-slot" aria-label="Session context">
        <div class="shell-context-head"><span>context</span><span class="shell-context-key">C</span></div>
        <div id="work-status-panel" class="work-status-panel" aria-live="polite">
          <div><span class="context-label">state</span><strong id="work-status">idle</strong></div>
          <span id="work-status-detail" class="context-meta">private transport</span>
          <button id="stop-turn" class="context-action" type="button" hidden>stop</button>
        </div>
        <details class="work-secondary" open><summary>run context</summary>
          <div id="run-summary-slot"></div>
          <div id="attention-slot"></div>
          <div id="live-activity-slot"></div>
          <div id="extension-slot"></div>
        </details>
        <div id="action-slot" class="shell-action-slot"></div>
      </aside>
    </div>`;
  wireWork(root);
  mountUploadModule(root);
  return root;
}

function messageSignature(transcript, window) {
  const windowSignature = transcriptLayoutSignature(
    window,
    transcript.length,
    state.entryWindowStart,
    state.entryWindowTotal,
    state.detachedEntryWindow,
  );
  if (transcript.length === 0) return `${state.renderedSessionId}:${windowSignature}`;
  return `${state.renderedSessionId}:${windowSignature}:${transcript
    .map((message, index) => {
      const key = String(message.key ?? message.messageKey ?? message.id ?? `entry-${index}`);
      const text = typeof message.text === "string" ? message.text : "";
      const start = typeof message.text === "string" ? message.text.slice(0, 64) : "";
      const end = typeof message.text === "string" ? message.text.slice(-64) : "";
      return `${key}:${message.kind ?? "message"}:${message.role ?? ""}:${text.length}:${start}:${end}:${message.errorMessage ?? message.message?.errorMessage ?? ""}:${message.stopReason ?? message.message?.stopReason ?? ""}:${message.detail ?? ""}`;
    })
    .join("|")}`;
}

function transcriptMarker(kind) {
  return (
    {
      user: "you",
      assistant: "ai",
      tool: "[]",
      decision: "?",
      compaction: "//",
      event: "--",
    }[kind] ?? "--"
  );
}

function toolCallsMarkup(message) {
  if (!isRecord(message) || !Array.isArray(message.content)) return "";
  const calls = message.content.filter((block) => isRecord(block) && block.type === "toolCall");
  return calls
    .map((call, index) => {
      const name = typeof call.name === "string" ? call.name : "tool";
      const args = textPreview(call.arguments, "no arguments");
      return `<details class="entry-tool-call"${index === 0 ? " open" : ""}><summary><span>tool</span><strong>${escapeHtml(name)}</strong></summary><pre>${escapeHtml(args)}</pre></details>`;
    })
    .join("");
}

function thinkingMarkup(message) {
  if (!isRecord(message) || !Array.isArray(message.content)) return "";
  return message.content
    .filter(
      (block) => isRecord(block) && block.type === "thinking" && typeof block.thinking === "string",
    )
    .map(
      (block) =>
        `<details class="entry-thinking"><summary>thinking</summary><p>${escapeHtml(block.thinking)}</p></details>`,
    )
    .join("");
}

function entryActionsMarkup(entry, key, failure) {
  const actions = [];
  if (entry.kind === "assistant" && entry.text.trim() !== "") {
    actions.push(`<button type="button" data-copy-key="${escapeHtml(key)}">copy</button>`);
    actions.push(
      `<button type="button" data-speak-key="${escapeHtml(key)}" aria-label="Read aloud">listen</button>`,
    );
    actions.push(`<button type="button" data-stop-speech aria-label="Stop reading">stop</button>`);
  }
  if (failure && entry.sendState?.status === "failed")
    actions.push(
      `<button type="button" data-retry-key="${escapeHtml(entry.sendState.localMessageKey)}">retry</button>`,
    );
  return actions.length > 0 ? `<div class="entry-actions">${actions.join("")}</div>` : "";
}

function createTranscriptNode(entry, index, key) {
  const message = isRecord(entry.message) ? entry.message : undefined;
  const failure = failureForMessage(message ?? entry);
  const node = document.createElement("article");
  node.className = `transcript-entry ${entry.kind}${failure ? " failed" : ""}${entry.transient ? " transient" : ""}${entry.live ? " live" : ""}`;
  node.dataset.messageKey = key;
  node.dataset.messageIndex = String(index);
  const title = typeof entry.title === "string" ? entry.title : (entry.role ?? entry.kind);
  const timestamp = entry.timestamp ? `<time>${escapeHtml(entry.timestamp)}</time>` : "";
  const header = `<div class="entry-head"><span class="entry-marker" aria-hidden="true">${transcriptMarker(entry.kind)}</span><span class="entry-kind">${escapeHtml(entry.kind)}</span><strong class="entry-title">${escapeHtml(title)}</strong>${entry.detail ? `<span class="entry-detail">${escapeHtml(entry.detail)}</span>` : ""}${timestamp}${entryActionsMarkup(entry, key, failure)}</div>`;
  let body = "";
  if (entry.kind === "decision") {
    const decision = isRecord(entry.decision) ? entry.decision : {};
    const decisionId = typeof decision.id === "string" ? decision.id : "";
    const decisionKind = typeof decision.kind === "string" ? decision.kind : "question";
    body = `<div class="decision-body"><p>${escapeHtml(entry.text || "waiting for input")}</p><div class="decision-actions">${
      decisionKind === "question"
        ? `<button class="secondary" type="button" data-answer="${escapeHtml(decisionId)}">answer</button>`
        : `<button class="primary" type="button" data-decision="${escapeHtml(decisionId)}" data-value="${decisionKind === "confirm" ? "yes" : "allow"}">${decisionKind === "confirm" ? "yes" : "allow"}</button><button class="danger" type="button" data-decision="${escapeHtml(decisionId)}" data-value="${decisionKind === "confirm" ? "no" : "deny"}">${decisionKind === "confirm" ? "no" : "deny"}</button>`
    }</div></div>`;
  } else if (entry.kind === "compaction") {
    body = `<details class="compaction-body" open><summary>${escapeHtml(entry.detail || "context regrouped")}</summary><div class="markdown">${markdown(entry.text)}</div></details>`;
  } else if (entry.kind === "tool") {
    body = `<pre class="entry-output">${escapeHtml(entry.text || "working")}</pre>`;
  } else if (entry.kind === "event") {
    body = `<div class="entry-event-body">${entry.text ? markdown(entry.text) : ""}</div>`;
  } else {
    const text = entry.text.trim() === "" && entry.transient ? "working…" : entry.text;
    body = `<div class="markdown">${markdown(text)}</div>${thinkingMarkup(message)}${toolCallsMarkup(message)}${
      failure
        ? `<div class="turn-failure" role="alert"><strong>Turn failed</strong><span>${escapeHtml(failure.detail)}</span><span>${escapeHtml(failure.action)}</span></div>`
        : ""
    }`;
  }
  node.innerHTML = `${header}<div class="entry-body">${body}</div>`;
  return node;
}

function latestSendState() {
  return [...state.sendStates.values()].toSorted(
    (left, right) => right.sequence - left.sequence,
  )[0];
}

function renderSendStatus(root) {
  const target = root.querySelector("#send-status");
  if (!target) return;
  const send = latestSendState();
  if (!send) {
    target.textContent = "";
    target.dataset.state = "";
    return;
  }
  const labels = {
    sending:
      send.deliveryMode === "followUp"
        ? "follow-up: sending"
        : send.deliveryMode === "steer"
          ? "steer: sending"
          : "sending",
    queued: "queued offline · will send on reconnect",
    sent:
      send.deliveryMode === "followUp"
        ? "follow-up: queued"
        : send.deliveryMode === "steer"
          ? "steer: queued"
          : "sent · waiting for SyPi",
    running:
      send.deliveryMode === "followUp"
        ? "follow-up: running"
        : send.deliveryMode === "steer"
          ? "steer: running"
          : "SyPi is working",
    completed: "reply completed",
    failed: send.assistantMessageKey
      ? "turn failed · retry available"
      : "message failed · retry available",
  };
  target.textContent = labels[send.status] ?? "";
  target.dataset.state = send.status;
}

function transcriptAnchor(container) {
  const containerRect = container.getBoundingClientRect();
  const messagesInView = [...container.querySelectorAll("[data-message-key]")];
  const node = messagesInView.find((candidate) => {
    const rect = candidate.getBoundingClientRect();
    return rect.bottom > containerRect.top + 8;
  });
  if (!node) return undefined;
  const rect = node.getBoundingClientRect();
  return {
    key: node.dataset.messageKey,
    offset: rect.top - containerRect.top,
    scrollTop: container.scrollTop,
    atBottom: container.scrollHeight - container.scrollTop - container.clientHeight < 32,
  };
}

function transcriptHeightEstimate() {
  let total = 0;
  let count = 0;
  for (const value of state.transcriptMetrics.values()) {
    if (value > 0) {
      total += value;
      count += 1;
    }
  }
  return count === 0 ? TRANSCRIPT_ESTIMATED_HEIGHT : total / count;
}

function recordTranscriptMetric(key, height) {
  if (!key || height <= 0) return;
  state.transcriptMetrics.delete(key);
  state.transcriptMetrics.set(key, height);
  while (state.transcriptMetrics.size > TRANSCRIPT_METRIC_LIMIT) {
    const oldest = state.transcriptMetrics.keys().next().value;
    if (oldest === undefined) break;
    state.transcriptMetrics.delete(oldest);
  }
}

function renderTranscript(root, transcript) {
  if (state.transcriptWindowStart === undefined) {
    state.transcriptWindowStart = Math.max(0, transcript.length - TRANSCRIPT_WINDOW_SIZE);
  }
  if (state.transcriptFollowBottom) {
    state.transcriptWindowStart = Math.max(0, transcript.length - TRANSCRIPT_WINDOW_SIZE);
  }
  const requestedAnchor = state.transcriptRestore?.key;
  if (requestedAnchor) {
    const anchorIndex = transcript.findIndex(
      (message, index) =>
        String(message.key ?? message.messageKey ?? message.id ?? `message-${index}`) ===
        requestedAnchor,
    );
    const currentStart = state.transcriptWindowStart ?? 0;
    if (
      anchorIndex >= 0 &&
      (anchorIndex < currentStart || anchorIndex >= currentStart + TRANSCRIPT_WINDOW_SIZE)
    ) {
      state.transcriptWindowStart = Math.max(
        0,
        Math.min(anchorIndex - 8, Math.max(0, transcript.length - TRANSCRIPT_WINDOW_SIZE)),
      );
    }
  }
  const window = transcriptWindowBounds(transcript.length, state.transcriptWindowStart);
  const windowStart = window.start;
  const visible = transcript.slice(windowStart, window.end);
  const signature = messageSignature(visible, window);
  if (signature === state.transcriptSignature) return;
  const container = root.querySelector("#transcript");
  const history = root.querySelector("#transcript-history");
  const latest = root.querySelector("#transcript-latest");
  const empty = root.querySelector("#work-empty");
  if (!container || !history || !latest || !empty) return;
  const restore = state.transcriptRestore ?? transcriptAnchor(container);
  const wasAtBottom = state.transcriptFollowBottom || restore?.atBottom === true;
  const topSpacer =
    container.querySelector("[data-transcript-anchor=top]") ?? document.createElement("div");
  topSpacer.dataset.transcriptAnchor = "top";
  topSpacer.setAttribute("aria-hidden", "true");
  topSpacer.setAttribute("role", "presentation");
  topSpacer.className = "transcript-anchor";
  const bottomSpacer =
    container.querySelector("[data-transcript-anchor=bottom]") ?? document.createElement("div");
  bottomSpacer.dataset.transcriptAnchor = "bottom";
  bottomSpacer.setAttribute("aria-hidden", "true");
  bottomSpacer.setAttribute("role", "presentation");
  bottomSpacer.className = "transcript-anchor";
  const estimate = transcriptHeightEstimate();
  setExternalStyle(
    topSpacer,
    "height",
    `${Math.max(0, windowStart * estimate)}px`,
    "transcript-top",
  );
  setExternalStyle(
    bottomSpacer,
    "height",
    `${Math.max(0, transcript.length - windowStart - visible.length) * estimate}px`,
    "transcript-bottom",
  );
  if (topSpacer.parentElement !== container) container.prepend(topSpacer);
  if (bottomSpacer.parentElement !== container) container.append(bottomSpacer);
  const activeNodes = new Set();
  let cursor = topSpacer.nextElementSibling;
  visible.forEach((message, index) => {
    const absoluteIndex = windowStart + index;
    const key = String(
      message.key ?? message.messageKey ?? message.id ?? `message-${absoluteIndex}`,
    );
    const cached = state.messageRenderCache.get(key);
    const cachedSignature = cached?.signature;
    const nextSignature = messageSignature([message], {
      start: absoluteIndex,
      end: absoluteIndex + 1,
    });
    const node =
      cachedSignature === nextSignature
        ? cached.node
        : createTranscriptNode(message, absoluteIndex, key);
    if (node !== cached?.node) {
      state.messageRenderCache.set(key, {
        signature: nextSignature,
        node,
      });
    }
    node.dataset.messageIndex = String(absoluteIndex);
    node.querySelector("[data-speak-key]")?.setAttribute("data-speak-key", key);
    activeNodes.add(node);
    if (node === cursor) cursor = cursor.nextElementSibling;
    else container.insertBefore(node, cursor ?? bottomSpacer);
  });
  let child = container.firstElementChild;
  while (child) {
    const next = child.nextElementSibling;
    if (child !== topSpacer && child !== bottomSpacer && !activeNodes.has(child)) child.remove();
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
  if (latest)
    latest.hidden =
      state.transcriptFollowBottom &&
      state.detachedEntryWindow === undefined &&
      windowStart + visible.length >= transcript.length;
  const follow = root.querySelector("#transcript-follow");
  if (follow) {
    follow.textContent = state.transcriptFollowBottom ? "following" : "follow tail";
    follow.setAttribute("aria-pressed", String(state.transcriptFollowBottom));
  }
  const tailStatus = root.querySelector("#transcript-tail-status");
  if (tailStatus) tailStatus.textContent = state.transcriptFollowBottom ? "tail" : "paused";
  state.transcriptSignature = signature;
  const restoreScroll = () => {
    const containerRect = container.getBoundingClientRect();
    const anchor = restore?.key
      ? [...container.querySelectorAll("[data-message-key]")].find(
          (candidate) => candidate.dataset.messageKey === restore.key,
        )
      : undefined;
    if (anchor && restore) {
      const rect = anchor.getBoundingClientRect();
      container.scrollTop += rect.top - containerRect.top - restore.offset;
    } else if (restore?.scrollTop !== undefined && !wasAtBottom) {
      container.scrollTop = restore.scrollTop;
    } else if (wasAtBottom) {
      container.scrollTop = container.scrollHeight;
      requestAnimationFrame(() => {
        container.scrollTop = container.scrollHeight;
      });
    }
    state.transcriptRestore = undefined;
    for (const node of activeNodes) {
      const height = node.getBoundingClientRect().height;
      recordTranscriptMetric(node.dataset.messageKey, height);
    }
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(restoreScroll);
  else restoreScroll();
}

function composerModeForSession() {
  const sessionId = state.snapshot?.session?.id ?? "__pending__";
  const mode = state.composerDeliveryModes.get(sessionId);
  return mode === "followUp" || mode === "steer" ? mode : "normal";
}

function setComposerMode(mode) {
  if (mode !== "normal" && mode !== "steer" && mode !== "followUp") return;
  const sessionId = state.snapshot?.session?.id ?? "__pending__";
  state.composerDeliveryModes.set(sessionId, mode);
  renderWork();
}

function workSessionBusy() {
  const session = state.snapshot?.session;
  return (
    session?.idle === false ||
    (state.streamMessage !== undefined && !state.streamMessageEnded) ||
    [...state.liveActivity.values()].some((activity) =>
      ["running", "streaming"].includes(activity.status),
    )
  );
}

function registeredStopAction() {
  const actions = Array.isArray(globalThis.SyPiRemoteActions) ? globalThis.SyPiRemoteActions : [];
  return actions.find(
    (action) =>
      isRecord(action) &&
      ["stop", "stop-turn", "abort-turn", "cancel-turn"].includes(action.id) &&
      typeof action.run === "function",
  );
}

function renderWorkStatus(root) {
  const busy = workSessionBusy();
  const latest = latestSendState();
  const status = !state.connected
    ? "offline"
    : latest?.status === "failed" && !busy
      ? "failed"
      : busy
        ? "streaming"
        : "idle";
  const shellState = root.querySelector("#shell-state");
  const workStatus = root.querySelector("#work-status");
  const statusDetail = root.querySelector("#work-status-detail");
  const turnStatus = root.querySelector("#work-turn-status");
  if (shellState) shellState.textContent = status;
  if (workStatus) {
    workStatus.textContent = status;
    workStatus.dataset.state = status;
  }
  if (statusDetail) {
    statusDetail.textContent =
      status === "offline"
        ? "reconnect to continue"
        : status === "failed"
          ? "retry the last turn"
          : busy
            ? `${state.liveActivity.size} live tool${state.liveActivity.size === 1 ? "" : "s"}`
            : "private transport";
  }
  if (turnStatus) turnStatus.textContent = `${state.connected ? "live" : "offline"} · ${status}`;
  const stop = root.querySelector("#stop-turn");
  const stopAction = registeredStopAction();
  if (stop) {
    stop.hidden = !busy || stopAction === undefined;
    stop.disabled = stopAction === undefined;
    stop.textContent = stopAction?.label ?? "stop";
  }
}

function renderComposerModes(root) {
  const busy = workSessionBusy();
  const selected = composerModeForSession();
  const mode = busy ? (selected === "normal" ? "steer" : selected) : "normal";
  for (const button of root.querySelectorAll("[data-delivery-mode]")) {
    if (!(button instanceof HTMLButtonElement)) continue;
    const value = button.dataset.deliveryMode;
    button.hidden = value !== "normal" && !busy;
    button.setAttribute("aria-pressed", String(value === mode));
  }
  const label = root.querySelector("#composer-mode-label");
  if (label)
    label.textContent = busy
      ? `${mode === "followUp" ? "follow-up" : "steer"} · enter to queue`
      : "enter to send";
  const composer = root.querySelector("#composer");
  if (composer instanceof HTMLTextAreaElement)
    composer.placeholder = busy ? "Queue an instruction or /command" : "Type a prompt or /command";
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
  if (title) title.textContent = "Work";
  const sessionLabel = state.workView.querySelector("#work-session-label");
  if (sessionLabel) {
    const session = state.snapshot?.session;
    const titleValue = session ? sessionTitle(session) : "pending";
    sessionLabel.textContent = titleValue || session?.id?.slice(0, 8) || "pending";
  }
  const runSummary = state.workView.querySelector("#run-summary-slot");
  const nextRunSummary = runSummaryMarkup();
  if (runSummary && runSummary.dataset.markup !== nextRunSummary) {
    runSummary.innerHTML = nextRunSummary;
    runSummary.dataset.markup = nextRunSummary;
  }
  if (runSummary)
    runSummary.hidden = state.preferences?.panels.runSummary === false || nextRunSummary === "";
  const attention = state.workView.querySelector("#attention-slot");
  const nextAttention = attentionMarkup(state.snapshot?.pendingDecisions ?? []);
  if (attention && attention.dataset.markup !== nextAttention) {
    attention.innerHTML = nextAttention;
    attention.dataset.markup = nextAttention;
  }
  if (attention)
    attention.hidden = state.preferences?.panels.attention === false || nextAttention === "";
  const composer = state.workView.querySelector("#composer");
  if (composer instanceof HTMLTextAreaElement) {
    if (document.activeElement !== composer && composer.value !== state.composerDraft)
      composer.value = state.composerDraft;
    composer.disabled = state.pendingRequests > 0;
  }
  const transcript = workTranscriptEntries();
  renderWorkStatus(state.workView);
  renderComposerModes(state.workView);
  renderLiveActivity(state.workView);
  renderActionController(state.workView);
  void renderExtensionModules(state.workView);
  renderTranscript(state.workView, transcript);
  renderSendStatus(state.workView);
  mountUploadModule(state.workView);
}

function setSessionEntries(entries, start, total) {
  const session = state.snapshot?.session;
  if (!session) return;
  const bounded = boundEntryWindow(
    entries,
    start,
    total,
    TRANSCRIPT_RETAINED_ENTRY_LIMIT,
    state.transcriptFollowBottom ? "latest" : "start",
  );
  if (bounded.latest && state.detachedEntryWindow === undefined)
    state.detachedEntryWindow = bounded.latest;
  state.loadedEntries = bounded.entries;
  state.entryWindowStart = bounded.start;
  state.entryWindowTotal = bounded.total;
  session.entries = bounded.entries;
  if (session.entryWindow) session.entryWindow = { start: bounded.start, total: bounded.total };
  invalidateMessageProjection();
}

function mergeEntryWindow(entries, start, total) {
  const existing = state.loadedEntries;
  if (existing.length === 0) {
    setSessionEntries(entries, start, total);
    return;
  }
  const currentStart = state.entryWindowStart;
  const currentEnd = currentStart + existing.length;
  const incomingEnd = start + entries.length;
  if (incomingEnd < currentStart || start > currentEnd) {
    if (state.transcriptFollowBottom) {
      state.detachedEntryWindow = undefined;
      setSessionEntries(entries, start, total);
    } else {
      state.detachedEntryWindow = { entries, start, total };
      const session = state.snapshot?.session;
      state.entryWindowTotal = total;
      if (session) {
        session.entries = existing;
        if (session.entryWindow) session.entryWindow = { start: currentStart, total };
      }
    }
    return;
  }
  const existingOffset = start - currentStart;
  if (
    total === state.entryWindowTotal &&
    existingOffset >= 0 &&
    start + entries.length <= currentStart + existing.length &&
    entries.every((entry, index) => messageEntryEquivalent(entry, existing[existingOffset + index]))
  ) {
    const session = state.snapshot?.session;
    if (session) {
      session.entries = existing;
      if (session.entryWindow)
        session.entryWindow = { start: state.entryWindowStart, total: state.entryWindowTotal };
    }
    return;
  }
  const mergedStart = Math.min(currentStart, start);
  const mergedEnd = Math.max(currentStart + existing.length, start + entries.length);
  const merged = Array.from({ length: mergedEnd - mergedStart });
  existing.forEach((entry, index) => {
    merged[currentStart - mergedStart + index] = entry;
  });
  entries.forEach((entry, index) => {
    merged[start - mergedStart + index] = entry;
  });
  const bounded = boundEntryWindow(
    merged.filter((entry) => entry !== undefined),
    mergedStart,
    Math.max(state.entryWindowTotal, total, mergedEnd),
    TRANSCRIPT_RETAINED_ENTRY_LIMIT,
  );
  if (bounded.latest && state.detachedEntryWindow === undefined)
    state.detachedEntryWindow = bounded.latest;
  setSessionEntries(bounded.entries, bounded.start, bounded.total);
}

async function loadPreviousEntries() {
  if (state.entriesLoading || state.entryWindowStart <= 0 || !state.snapshot) return;
  const container = state.workView?.querySelector("#transcript");
  state.entriesLoading = true;
  state.transcriptRestore = container ? transcriptAnchor(container) : undefined;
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
    const nextStart = Math.max(0, current - TRANSCRIPT_WINDOW_SIZE);
    state.transcriptWindowStart = nextStart;
    const target = workTranscriptEntries()[nextStart];
    state.transcriptRestore = target
      ? {
          key: String(target.key ?? target.messageKey ?? target.id ?? `message-${nextStart}`),
          offset: 8,
        }
      : undefined;
    state.transcriptSignature = "";
    renderWork();
    return;
  }
  await loadPreviousEntries();
}

function showLatestMessages() {
  adoptDetachedLatest();
  state.transcriptFollowBottom = true;
  state.transcriptWindowStart = undefined;
  state.transcriptSignature = "";
  renderWork();
}

function adoptDetachedLatest() {
  const detached = state.detachedEntryWindow;
  if (!detached) return false;
  state.detachedEntryWindow = undefined;
  setSessionEntries(detached.entries, detached.start, detached.total);
  return true;
}

function mountUploadModule(root) {
  const slot = root.querySelector("#upload-slot");
  const sessionId = sessionStateStore.activeId() ?? "__pending__";
  if (!slot || typeof state.uploadFactory !== "function") return;
  try {
    const controller = uploadControllerStore.activate(sessionId, slot);
    if (controller === undefined) {
      toast("Attachments are unavailable in this browser");
      return;
    }
    state.uploadController = controller;
  } catch (error) {
    toast(error instanceof Error ? error.message : "Attachments could not load");
  }
}

function mountInstallController() {
  const factory = state.installFactory;
  if (typeof factory !== "function" || state.installController) return;
  try {
    const controller = factory({
      document,
      navigator,
      window,
      serviceWorker: navigator.serviceWorker,
      hasPendingWork: () => sessionStateStore.values().some(sessionHasPendingWork),
    });
    if (!controller || typeof controller.getStatus !== "function") return;
    state.installController = controller;
    const update = (status) => {
      state.installStatus = status;
      renderInstallButton();
      if (state.route === "more") {
        state.moduleSignatures.delete("more");
        renderSettings();
      }
    };
    if (typeof controller.subscribe === "function") controller.subscribe(update);
    else update(controller.getStatus());
    mountPushController();
  } catch (error) {
    toast(error instanceof Error ? error.message : "Install status is unavailable");
  }
}

function pushStatusLabel(status) {
  if (!status) return "Alerts are loading";
  switch (status?.status) {
    case "subscribed":
      return "Enabled on this device";
    case "enabling":
      return "Enabling alerts";
    case "disabling":
      return "Disabling alerts";
    case "reload":
      return "Checking this device";
    case "granted":
      return "Permission granted; alerts are off";
    case "denied":
      return "Blocked in browser settings";
    case "unsupported":
      return "Unavailable in this browser";
    case "error":
      return "Alerts could not be enabled";
    default:
      return "Permission needed";
  }
}

function pushActionLabel(status) {
  if (!status) return "Loading alerts";
  if (status?.status === "subscribed") return "Disable alerts";
  if (["enabling", "disabling", "reload"].includes(status?.status)) return "Working";
  if (status?.status === "denied") return "How to allow";
  return "Enable alerts";
}

function mountPushController() {
  const factory = state.pushFactory;
  if (typeof factory !== "function" || state.pushController || !state.installController) return;
  try {
    const controller = factory({
      request,
      navigator,
      window,
      Notification: globalThis.Notification,
      vapidPublicKey: state.snapshot?.vapidPublicKey ?? state.identity?.vapidPublicKey,
      onChange: (status) => {
        state.pushStatus = status;
        renderPushControls();
        if (state.route === "more") {
          state.moduleSignatures.delete("more");
          renderSettings();
        }
      },
    });
    if (!controller || typeof controller.getStatus !== "function") return;
    state.pushController = controller;
    state.pushStatus = controller.getStatus();
    renderPushControls();
    void controller.refresh?.();
  } catch (error) {
    state.pushStatus = {
      status: "error",
      reason: error instanceof Error ? error.message : "Alerts are unavailable",
    };
  }
}

function renderPushControls() {
  const button = elements.notifyButton;
  const status = state.pushStatus;
  if (!button || !status) return;
  button.textContent = pushActionLabel(status);
  button.disabled = ["enabling", "disabling", "reload", "unsupported"].includes(status.status);
  button.setAttribute("aria-label", `Completed-turn alerts: ${pushStatusLabel(status)}`);
}

async function togglePushAlerts() {
  const controller = state.pushController;
  if (!controller) {
    toast("Alerts are still loading");
    return;
  }
  const status = controller.getStatus();
  if (status.status === "denied") {
    toast("Allow notifications in browser settings, then reload this page");
    return;
  }
  const disabling = status.status === "subscribed";
  const result = disabling ? await controller.disable() : await controller.enable();
  if (!result.ok) {
    toast(result.reason);
    return;
  }
  if (disabling) return;
  const settings = isRecord(state.snapshot?.settings) ? state.snapshot.settings : {};
  if (settings.notifyCompletedTurns === true) return;
  if (await saveSettings({ ...settings, notifyCompletedTurns: true })) return;
  const rollback = await controller.disable();
  toast(
    rollback.ok
      ? "Alerts were not enabled because host settings could not be saved"
      : "Alerts need attention: host settings were not saved",
  );
}

function renderInstallButton() {
  const button = elements.installButton;
  const status = state.installStatus;
  if (!button || !status) return;
  button.hidden = status.installed === true;
  button.textContent = status.updateReady ? "Update" : "Install";
  button.setAttribute("aria-label", status.updateReady ? "Update SyPi" : "Install SyPi");
}

function wireWork(root) {
  root.querySelector("#send-button")?.addEventListener("click", () => void sendComposer());
  root.querySelector("#work-command-entry")?.addEventListener("click", openCommandPalette);
  root.querySelector("#transcript-follow")?.addEventListener("click", showLatestMessages);
  root
    .querySelector("#transcript-copy-last")
    ?.addEventListener("click", () => void copyLastMessage());
  root.querySelector("#listen-last-button")?.addEventListener("click", () => {
    const transcript = messages();
    const message = transcript.toReversed().find((candidate) => candidate.role === "assistant");
    if (message) speak(message.text);
    else toast("copy: no assistant reply yet");
  });
  root.querySelector("#slash-command-button")?.addEventListener("click", () => {
    const composer = root.querySelector("#composer");
    if (!(composer instanceof HTMLTextAreaElement)) return;
    const start = composer.selectionStart ?? composer.value.length;
    const end = composer.selectionEnd ?? start;
    const prefix = composer.value.slice(0, start);
    const insertion = prefix.endsWith("/") ? "" : "/";
    composer.setRangeText(insertion, start, end, "end");
    state.composerDraft = composer.value;
    updateComposerSlashHint(root);
    composer.focus();
  });
  root.querySelector("#stop-turn")?.addEventListener("click", () => void stopCurrentTurn());
  root
    .querySelectorAll("[data-delivery-mode]")
    .forEach((button) =>
      button.addEventListener("click", () =>
        setComposerMode(button.dataset.deliveryMode ?? "normal"),
      ),
    );
  root.querySelector(".work-secondary")?.addEventListener("toggle", (event) => {
    if (!(event.currentTarget instanceof HTMLDetailsElement)) return;
    elements.content.classList.toggle("work-details-open", event.currentTarget.open);
  });
  root.querySelector("#copy-last-button")?.addEventListener("click", () => void copyLastMessage());
  root.querySelector("#paste-button")?.addEventListener("click", () => void pasteClipboard());
  const composer = root.querySelector("#composer");
  composer?.addEventListener("input", () => {
    state.composerDraft = composer.value;
    updateComposerSlashHint(root);
  });
  composer?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void sendComposer();
    }
  });
  root.querySelector("#voice-button")?.addEventListener("click", startVoiceInput);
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
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (!button || !root.contains(button)) return;
    if (button.dataset.decision) {
      void resolveDecision(button.dataset.decision, button.dataset.value);
      return;
    }
    if (button.dataset.answer) {
      void askInput("Answer this agent", "The agent is waiting for a response.", "Answer").then(
        (value) => {
          if (typeof value === "string") void resolveDecision(button.dataset.answer, value);
          return undefined;
        },
      );
      return;
    }
    if (button.dataset.copyKey !== undefined) {
      void copyTranscriptMessage(button.dataset.copyKey);
      return;
    }
    if (button.dataset.retryKey !== undefined) {
      void retryFailedSend(button.dataset.retryKey);
      return;
    }
    if (button.dataset.speakKey !== undefined) {
      const message = workTranscriptEntries().find(
        (candidate) => candidate.key === button.dataset.speakKey,
      );
      if (message) speak(message.text);
      return;
    }
    if (button.hasAttribute("data-stop-speech")) stopSpeaking();
  });
  updateComposerSlashHint(root);
}

function updateComposerSlashHint(root) {
  const composer = root.querySelector("#composer");
  const hint = root.querySelector("#composer-slash-hint");
  if (!(composer instanceof HTMLTextAreaElement) || !hint) return;
  hint.hidden = !composer.value.trimStart().startsWith("/");
}

async function stopCurrentTurn() {
  const action = registeredStopAction();
  if (!action) {
    toast("stop: the private host does not expose turn cancellation");
    return;
  }
  await runRegisteredAction(action.id);
}

async function copyTranscriptMessage(key) {
  const entry = workTranscriptEntries().find((candidate) => candidate.key === key);
  if (!entry || entry.text.trim() === "") {
    toast("copy: no text in this entry");
    return;
  }
  try {
    await navigator.clipboard.writeText(entry.text);
    toast("copy: entry copied");
  } catch {
    toast("copy: clipboard access was denied");
  }
}

async function retryFailedSend(localMessageKey) {
  const session = activeSessionState();
  const send = session.sendStates.get(localMessageKey);
  if (!send || send.status !== "failed") {
    toast("retry: failed turn is no longer available");
    return;
  }
  const draft = {
    content: typeof send.content === "string" ? send.content : "",
    attachments: Array.isArray(send.attachments)
      ? send.attachments.map((attachment) => ({ ...attachment }))
      : [],
  };
  session.sendStates.delete(localMessageKey);
  session.composerDraft = draft.content;
  session.attachments = draft.attachments.map((attachment) => ({ ...attachment }));
  const controller = uploadControllerStore.get(session.id);
  controller?.restore?.(draft.attachments);
  state.composerDraft = draft.content;
  state.attachments = draft.attachments.map((attachment) => ({ ...attachment }));
  state.transcriptSignature = "";
  renderWork();
  const composer = state.workView?.querySelector("#composer");
  if (composer instanceof HTMLTextAreaElement) {
    composer.value = draft.content;
    composer.focus({ preventScroll: true });
  }
  await sendComposer();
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

async function loadAttachmentFiles(files) {
  const controller = state.uploadController;
  if (!controller || typeof controller.select !== "function") {
    toast("Attachments are still loading");
    return;
  }
  await controller.select("file", files);
}

async function sendComposer() {
  const composer = state.workView?.querySelector("#composer");
  const content = composer?.value.trim() ?? state.composerDraft.trim();
  const sessionId = state.snapshot?.session?.id ?? "__pending__";
  const session = sessionStateFor(sessionId) ?? activeSessionState();
  const uploadController = uploadControllerStore.get(sessionId);
  const attachments = uploadController?.getAttachments?.() ?? session.attachments;
  if (content === "" && attachments.length === 0) return;
  const deliveryMode = workSessionBusy()
    ? composerModeForSession() === "followUp"
      ? "followUp"
      : "steer"
    : undefined;
  const send = {
    localMessageKey: `local-${randomToken()}`,
    content,
    baselineIds: baselineIds(),
    sequence: state.sendSequence + 1,
    status: "sending",
    deliveryMode,
    errorMessage: undefined,
    attachments: attachments.map((attachment) => ({ ...attachment })),
  };
  state.sendSequence = send.sequence;
  session.sendStates.set(send.localMessageKey, send);
  session.pendingRequests += 1;
  invalidateSessionMessageProjection(session);
  state.transcriptFollowBottom = true;
  state.transcriptSignature = "";
  if (composer) composer.disabled = true;
  if (composer) composer.value = "";
  state.composerDraft = "";
  renderWork();
  try {
    const result = await request("api/messages", {
      method: "POST",
      body: {
        content,
        ...(state.snapshot?.session?.id === undefined ? {} : { sessionId }),
        attachments,
        ...(deliveryMode === undefined ? {} : { deliverAs: deliveryMode }),
        idempotencyKey: randomToken(),
      },
      queue: true,
    });
    if (clearAcceptedSendAttachments(send, session, uploadController)) {
      send.status = result.queued === true ? "queued" : "sent";
    }
    invalidateSessionMessageProjection(session);
    if (isActiveSession(sessionId)) {
      state.transcriptSignature = "";
      renderWork();
      scheduleRefresh("message-sent", 0);
    }
  } catch (error) {
    send.status = "failed";
    send.errorMessage = error instanceof Error ? error.message : "Message could not be sent";
    send.unread = true;
    restoreFailedSendDraft(session, send);
    invalidateSessionMessageProjection(session);
    if (isActiveSession(sessionId)) {
      state.composerDraft = content;
      state.transcriptSignature = "";
      renderWork();
      const activeComposer = state.workView?.querySelector("#composer");
      if (activeComposer) {
        activeComposer.value = content;
        activeComposer.focus({ preventScroll: true });
      }
    }
  } finally {
    session.pendingRequests = Math.max(0, session.pendingRequests - 1);
    if (isActiveSession(sessionId)) {
      const activeComposer = state.workView?.querySelector("#composer");
      if (activeComposer) activeComposer.disabled = session.pendingRequests > 0;
    }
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
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance !== "function") {
    toast("Read aloud is not available in this browser");
    return;
  }
  const content = String(text ?? "").trim();
  if (content === "") {
    toast("There is no reply to read aloud");
    return;
  }
  try {
    speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(content);
    utterance.rate = 1;
    utterance.addEventListener("error", () => toast("Read aloud stopped"), { once: true });
    speechSynthesis.speak(utterance);
  } catch {
    toast("Read aloud could not start");
  }
}

function stopSpeaking() {
  if (!("speechSynthesis" in window)) return;
  try {
    speechSynthesis.cancel();
  } catch {
    toast("Read aloud could not stop");
  }
}

async function resolveDecision(requestId, value) {
  try {
    await request("api/decisions", { method: "POST", body: { requestId, value } });
    await refresh();
  } catch (error) {
    toast(error instanceof Error ? error.message : "Decision could not be resolved");
  }
}

function renderAgents() {
  const snapshot = currentAgents();
  const root = moduleContent();
  const signature = `${snapshot.availableAgents.join(",")}|${snapshot.records
    .map(
      (agent) =>
        `${agent.id}:${agent.status}:${agent.summary ?? agent.task}:${agent.toolCalls ?? 0}:${agent.isolated ? 1 : 0}`,
    )
    .join(";")}`;
  if (root.dataset.signature === signature) return;
  root.dataset.signature = signature;
  const form = `<form id="spawn-form" class="inline-form"><select id="spawn-name" aria-label="Agent role">${snapshot.availableAgents.map((name) => `<option>${escapeHtml(name)}</option>`).join("")}</select><input id="spawn-task" class="field" required aria-label="Agent task" placeholder="What should this agent own?" /><button class="primary">Spawn</button></form>`;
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
  root.innerHTML = `${viewHeading("Run control", "Runs")}${form}${rows}`;
  root.querySelector("#spawn-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = root.querySelector("#spawn-name")?.value;
    const task = root.querySelector("#spawn-task")?.value.trim();
    if (name && task) void agentCommand({ op: "spawn", name, task, worktree: true });
  });
  root.querySelectorAll("[data-agent-send]").forEach((button) =>
    button.addEventListener("click", () => {
      void askInput(
        "Message this agent",
        "Send a focused update to the selected agent.",
        "Message",
      ).then((text) => {
        if (typeof text === "string" && text.trim() !== "") {
          void agentCommand({ op: "send", agentId: button.dataset.agentSend, text });
        }
        return undefined;
      });
    }),
  );
  for (const operation of ["cancel", "merge", "prune"]) {
    root.querySelectorAll(`[data-agent-${operation}]`).forEach((button) =>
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
    toast(error instanceof Error ? error.message : "Agent command failed");
  }
}

function contentViewerFactory() {
  if (typeof state.contentViewerMount === "function") return state.contentViewerMount;
  const remote = globalThis.SyPiRemote;
  if (isRecord(remote) && typeof remote.mountContentViewer === "function") {
    return remote.mountContentViewer;
  }
  const viewer = globalThis.SyPiContentViewer;
  return isRecord(viewer) && typeof viewer.mount === "function" ? viewer.mount : undefined;
}

function destroyContentViewer() {
  if (state.contentViewer && typeof state.contentViewer.destroy === "function") {
    try {
      state.contentViewer.destroy();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Content viewer could not close");
    }
  }
  state.contentViewer = undefined;
  state.contentViewerTarget = undefined;
  state.contentViewerKey = undefined;
}

function mountArtifactContent(root, selected) {
  const target = root.querySelector("#artifact-content-viewer");
  if (!target) return;
  const key = `${selected.id}:${selected.text.length}:${selected.text.slice(-64)}`;
  const factory = contentViewerFactory();
  if (factory && state.contentViewerTarget === target && state.contentViewerKey === key) return;
  if (state.contentViewerTarget !== target) destroyContentViewer();
  if (factory) {
    try {
      if (state.contentViewer && typeof state.contentViewer.setContent === "function") {
        state.contentViewer.setContent(selected.text);
      } else {
        state.contentViewer = factory(target, {
          content: selected.text,
          title: selected.title,
          onExport: () => toast("Export is available from the artifact source"),
        });
      }
      state.contentViewerTarget = target;
      state.contentViewerKey = key;
      return;
    } catch (error) {
      state.contentViewer = undefined;
      state.contentViewerTarget = undefined;
      state.contentViewerKey = undefined;
      toast(error instanceof Error ? error.message : "Content viewer could not mount");
    }
  }
  target.innerHTML = `<div class="markdown">${markdown(selected.text)}</div>`;
  state.contentViewerTarget = target;
  state.contentViewerKey = `fallback:${key}`;
}

function renderArtifacts() {
  const rows = artifacts();
  const root = moduleContent();
  const signature = `${state.artifactMode}:${state.selectedArtifact}:${rows
    .map((row) => `${row.id}:${row.text.length}:${row.text.slice(-32)}`)
    .join("|")}`;
  if (root.dataset.signature === signature) {
    const selected = rows[Math.min(state.selectedArtifact, rows.length - 1)];
    if (selected && state.artifactMode === "render") mountArtifactContent(root, selected);
    return;
  }
  root.dataset.signature = signature;
  if (rows.length === 0) {
    destroyContentViewer();
    root.innerHTML = `${viewHeading("Project output", "Output")}${projectTabs("artifacts")}${emptyState("R", "Nothing collected yet", "Markdown replies and summaries will gather here as the session works.")}`;
    return;
  }
  const selected = rows[Math.min(state.selectedArtifact, rows.length - 1)];
  const detail =
    state.artifactMode === "source"
      ? `<pre class="source-view">${escapeHtml(selected.text)}</pre>`
      : `<div id="artifact-content-viewer" class="artifact-content-viewer"></div>`;
  root.innerHTML = `${viewHeading("Project output", "Output")}${projectTabs("artifacts")}<div class="split-view"><div class="split-index artifact-list">${rows.map((row, index) => `<button class="artifact-row" data-artifact="${index}"><span><span class="row-title">${escapeHtml(row.title)}</span><span class="row-meta">Markdown</span></span><span aria-hidden="true">›</span></button>`).join("")}</div><article class="split-detail"><div class="artifact-head"><span class="eyebrow">${escapeHtml(selected.type)}</span><button id="source-toggle" class="quiet">${state.artifactMode === "source" ? "Rendered" : "Source"}</button></div>${detail}</article></div>`;
  root.querySelectorAll("[data-artifact]").forEach((button) =>
    button.addEventListener("click", () => {
      state.selectedArtifact = Number(button.dataset.artifact);
      renderArtifacts();
    }),
  );
  root.querySelector("#source-toggle")?.addEventListener("click", () => {
    state.artifactMode = state.artifactMode === "source" ? "render" : "source";
    if (state.artifactMode === "source") destroyContentViewer();
    renderArtifacts();
  });
  if (state.artifactMode === "render") mountArtifactContent(root, selected);
}

function destroyDiffViewer() {
  if (state.diffViewer && typeof state.diffViewer.destroy === "function") {
    try {
      state.diffViewer.destroy();
    } catch (error) {
      toast(error instanceof Error ? error.message : "Diff viewer could not close");
    }
  }
  if (state.diffViewerRoot) {
    state.diffViewerRoot.dataset.loaded = "false";
    state.diffViewerRoot.dataset.loading = "false";
  }
  state.diffViewer = undefined;
  state.diffViewerRoot = undefined;
}

async function showDiff() {
  const root = moduleContent();
  if (root.dataset.loaded === "true") return;
  if (root.dataset.loading === "true") return;
  root.dataset.loading = "true";
  try {
    const payload = await request("api/diff");
    if (!root.isConnected || state.activeModuleRoot !== root) {
      root.dataset.loading = "false";
      return;
    }
    const target = document.createElement("div");
    target.className = "diff-viewer-slot";
    root.innerHTML = `${viewHeading("Working tree", "Changes")}${projectTabs("changes")}`;
    root.append(target);
    const factory = state.diffFactory;
    if (typeof factory === "function") {
      try {
        state.diffViewer = factory({
          diff: typeof payload.diff === "string" ? payload.diff : "",
          root: target,
          mode: "auto",
          showWhitespace: false,
          lineNumbers: true,
        });
        state.diffViewerRoot = root;
      } catch (error) {
        state.diffViewer = undefined;
        state.diffViewerRoot = undefined;
        toast(error instanceof Error ? error.message : "Diff viewer could not mount");
      }
    }
    if (!state.diffViewer) {
      const diff = typeof payload.diff === "string" ? payload.diff : "";
      const html = diff
        .split("\n")
        .map(
          (line) =>
            `<span class="diff-line ${line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "remove" : line.startsWith("@@") ? "hunk" : ""}">${escapeHtml(line)}</span>`,
        )
        .join("");
      target.innerHTML = `<pre class="diff-view">${html || "No changes"}</pre>`;
    }
    root.dataset.loaded = "true";
  } catch (error) {
    root.dataset.loading = "false";
    root.innerHTML = `${viewHeading("Working tree", "Changes")}${projectTabs("changes")}${emptyState("", "Changes unavailable", error instanceof Error ? error.message : "Diff could not be read")}`;
  }
}

function formatFileSize(size) {
  if (typeof size !== "number") return "Folder";
  if (size < 1024) return `${size} B`;
  if (size < 1_048_576) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / 1_048_576).toFixed(1)} MB`;
}

function formatFileModified(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function fileBreadcrumbs(path) {
  const segments = path ? path.split("/").filter(Boolean) : [];
  const crumbs = ['<button type="button" class="file-crumb" data-file-path="">Project</button>'];
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    crumbs.push('<span class="file-crumb-separator" aria-hidden="true">/</span>');
    crumbs.push(
      `<button type="button" class="file-crumb" data-file-path="${escapeHtml(current)}">${escapeHtml(segment)}</button>`,
    );
  }
  return crumbs.join("");
}

function fileReadFailure(error) {
  const message = error instanceof Error ? error.message : "File could not be read";
  if (/binary/iu.test(message)) {
    return emptyState(
      "",
      "This file is binary",
      "Binary files stay private and cannot be opened in the editor.",
    );
  }
  if (/1 MiB|exceeds/iu.test(message)) {
    return emptyState(
      "",
      "This file is too large",
      "Files over 1 MiB are not loaded into the mobile editor.",
    );
  }
  if (/sensitive/iu.test(message)) {
    return emptyState(
      "",
      "This file needs confirmation",
      "Sensitive project files require an explicit confirmation before saving.",
    );
  }
  return emptyState("!", "File unavailable", message);
}

function renderFiles() {
  const root = moduleContent();
  const pathKey = state.filePath;
  if (root.dataset.loaded === "true" && root.dataset.path === pathKey) return;
  root.dataset.path = pathKey;
  root.dataset.loaded = "false";
  root.innerHTML = `${viewHeading("Project files", "Files")}${projectTabs("files")}${emptyState("F", "Loading files", "Reading the trusted project boundary.")}`;
  return request(`api/files?path=${encodeURIComponent(state.filePath)}`)
    .then((payload) => {
      const parent = state.filePath.includes("/")
        ? state.filePath.slice(0, state.filePath.lastIndexOf("/"))
        : "";
      const rows = [
        ...(state.filePath
          ? [{ name: "..", path: parent, kind: "directory", modifiedAt: "", sensitive: false }]
          : []),
        ...(Array.isArray(payload.files) ? payload.files : []),
      ];
      const index = rows.length
        ? rows
            .map((file) => {
              const selected = state.selectedFile?.path === file.path;
              const kind = file.kind === "directory" ? "Folder" : "File";
              const metadata = [
                kind,
                ...(file.size === undefined ? [] : [formatFileSize(file.size)]),
                formatFileModified(file.modifiedAt),
              ]
                .filter(Boolean)
                .join(" · ");
              return `<button class="file-row ${selected ? "is-selected" : ""}" data-file-path="${escapeHtml(file.path)}" data-file-kind="${file.kind}" data-file-name="${escapeHtml(file.name).toLowerCase()}" aria-current="${selected ? "true" : "false"}"><span class="file-icon" aria-hidden="true"></span><span class="file-copy"><span class="file-name">${file.name === ".." ? "Back to parent" : escapeHtml(file.name)}</span><span class="file-meta">${file.sensitive ? '<span class="file-sensitive">Sensitive</span>' : ""}<span>${metadata}</span></span></span><span class="file-disclosure" aria-hidden="true">›</span></button>`;
            })
            .join("")
        : `<div class="file-empty"><strong>This folder is empty</strong><span>Create or add files from your project, then return here.</span></div>`;
      const detail = state.selectedFile
        ? `<div class="file-detail-toolbar"><button type="button" class="quiet file-back" data-file-back>Back to files</button><div class="file-editor-title"><strong title="${escapeHtml(state.selectedFile.path)}">${escapeHtml(state.selectedFile.path)}</strong><span>${state.selectedFile.sensitive ? "Sensitive file" : "Tracked text file"}</span></div><span id="file-save-state" class="file-save-state" data-state="${state.fileSaveState}">${state.fileSaveState === "dirty" ? "Unsaved changes" : state.fileSaveState === "saving" ? "Saving" : state.fileSaveState === "conflict" ? "Changed elsewhere" : "Saved"}</span><button id="save-file" class="primary" ${state.fileSaveState === "saving" ? "disabled" : ""}>Save</button></div><textarea id="file-editor" class="editor" spellcheck="false" aria-label="Editing ${escapeHtml(state.selectedFile.path)}">${escapeHtml(state.selectedFile.content)}</textarea>`
        : `<div class="file-detail-empty"><span class="file-detail-symbol" aria-hidden="true"></span><strong>Select a file to preview or edit</strong><p>Folders stay on the left. Your project boundary and ignored paths stay protected.</p></div>`;
      root.innerHTML = `${viewHeading("Project files", "Files")}${projectTabs("files")}<section class="files-surface ${state.selectedFile ? "has-selection" : ""}" aria-label="Project file browser"><div class="file-browser-head"><nav class="file-breadcrumbs" aria-label="Current folder">${fileBreadcrumbs(state.filePath)}</nav><label class="file-search"><span class="sr-only">Filter current folder</span><input id="file-filter" type="search" value="${escapeHtml(state.fileFilter)}" placeholder="Filter this folder" autocomplete="off"/></label></div><div class="file-browser"><div class="file-browser-list"><div class="file-list-summary"><span data-file-count>${rows.length} ${rows.length === 1 ? "item" : "items"}</span><span>Folders first</span></div><div class="file-list">${index}<div class="file-empty file-filter-empty" data-file-no-results hidden><strong>No matching files</strong><span>Try a different name or clear the filter.</span></div></div></div><div class="file-detail">${detail}</div></div></section>`;
      root.dataset.loaded = "true";
      root
        .querySelectorAll(".file-row[data-file-path]")
        .forEach((button) =>
          button.addEventListener(
            "click",
            () => void openFile(button.dataset.filePath, button.dataset.fileKind),
          ),
        );
      root
        .querySelectorAll(".file-crumb")
        .forEach((button) =>
          button.addEventListener(
            "click",
            () => void openFile(button.dataset.filePath ?? "", "directory"),
          ),
        );
      root.querySelector("[data-file-back]")?.addEventListener("click", () => {
        state.selectedFile = undefined;
        state.fileSaveState = "clean";
        root.dataset.loaded = "false";
        void renderFiles();
      });
      const applyFileFilter = (value) => {
        const query = value.trim().toLowerCase();
        let visibleRows = 0;
        root.querySelectorAll(".file-row").forEach((row) => {
          if (!(row instanceof HTMLElement)) return;
          const hidden = Boolean(query && !row.dataset.fileName?.includes(query));
          row.hidden = hidden;
          if (!hidden) visibleRows += 1;
        });
        const count = root.querySelector("[data-file-count]");
        if (count) count.textContent = `${visibleRows} ${visibleRows === 1 ? "item" : "items"}`;
        const noResults = root.querySelector("[data-file-no-results]");
        if (noResults instanceof HTMLElement) noResults.hidden = !query || visibleRows > 0;
      };
      applyFileFilter(state.fileFilter);
      root.querySelector("#file-filter")?.addEventListener("input", (event) => {
        const input = event.currentTarget;
        if (!(input instanceof HTMLInputElement)) return;
        state.fileFilter = input.value;
        applyFileFilter(input.value);
      });
      root.querySelector("#file-editor")?.addEventListener("input", () => {
        state.fileSaveState = "dirty";
        const status = root.querySelector("#file-save-state");
        if (status) {
          status.dataset.state = "dirty";
          status.textContent = "Unsaved changes";
        }
      });
      root.querySelector("#save-file")?.addEventListener("click", () => void saveFile());
      return undefined;
    })
    .catch((error) => {
      root.dataset.loaded = "false";
      root.innerHTML = `${viewHeading("Project files", "Files")}${projectTabs("files")}${emptyState("!", "Files unavailable", error instanceof Error ? error.message : "Files unavailable")}`;
      return undefined;
    });
}

async function openFile(path, kind) {
  if (kind === "directory") {
    state.filePath = path;
    state.selectedFile = undefined;
    state.fileFilter = "";
    state.fileSaveState = "clean";
    moduleContent().dataset.loaded = "false";
    await renderFiles();
    return;
  }
  try {
    state.selectedFile = await request(`api/file?path=${encodeURIComponent(path)}`);
    state.fileSaveState = "clean";
    moduleContent().dataset.loaded = "false";
    await renderFiles();
  } catch (error) {
    const root = moduleContent();
    root.dataset.loaded = "true";
    root.innerHTML = `${viewHeading("Project files", "Files")}${projectTabs("files")}<section class="files-surface has-selection"><div class="file-browser"><div class="file-browser-list"><button type="button" class="quiet file-back" data-file-back>Back to files</button></div><div class="file-detail">${fileReadFailure(error)}</div></div></section>`;
    root.querySelector("[data-file-back]")?.addEventListener("click", () => {
      state.selectedFile = undefined;
      root.dataset.loaded = "false";
      void renderFiles();
    });
  }
}

async function saveFile() {
  if (state.fileSaveState === "saving") return;
  const editor = moduleContent().querySelector("#file-editor");
  const content = editor?.value;
  if (!state.selectedFile || content === undefined) return;
  state.fileSaveState = "saving";
  const root = moduleContent();
  const status = root.querySelector("#file-save-state");
  const save = root.querySelector("#save-file");
  if (status) {
    status.dataset.state = "saving";
    status.textContent = "Saving";
  }
  if (save instanceof HTMLButtonElement) save.disabled = true;
  if (editor instanceof HTMLTextAreaElement) editor.disabled = true;
  const acknowledgeSensitive =
    !state.selectedFile.sensitive ||
    (await askConfirmation(
      "Save a sensitive file",
      "This file may contain credentials or secrets.",
      "Save anyway",
    ));
  if (!acknowledgeSensitive) {
    state.fileSaveState = "dirty";
    if (status) {
      status.dataset.state = "dirty";
      status.textContent = "Unsaved changes";
    }
    if (save instanceof HTMLButtonElement) save.disabled = false;
    if (editor instanceof HTMLTextAreaElement) editor.disabled = false;
    return;
  }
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
    state.fileSaveState = "clean";
    moduleContent().dataset.loaded = "false";
    await renderFiles();
  } catch (error) {
    state.fileSaveState = /changed since|no longer exists/iu.test(
      error instanceof Error ? error.message : "",
    )
      ? "conflict"
      : "dirty";
    const failureStatus = moduleContent().querySelector("#file-save-state");
    if (failureStatus) {
      failureStatus.dataset.state = state.fileSaveState;
      failureStatus.textContent =
        state.fileSaveState === "conflict" ? "Changed elsewhere" : "Save failed";
    }
    if (save instanceof HTMLButtonElement) save.disabled = false;
    if (editor instanceof HTMLTextAreaElement) editor.disabled = false;
    toast(error instanceof Error ? error.message : "File could not be saved");
  }
}

function terminalKeyButtons(secondary) {
  const enabled = terminalInputAvailable();
  return TERMINAL_KEYS.filter((key) => Boolean(key.secondary) === secondary)
    .map(
      (key) =>
        `<button type="button" class="terminal-key" data-terminal-key="${key.id}" aria-label="${key.name}" ${enabled ? "" : "disabled"}>${key.label}</button>`,
    )
    .join("");
}

function terminalStatusLabel() {
  return terminalIslandStatusLabel(state.terminalStatus, state.terminalPty);
}

function terminalModeLabel() {
  if (!state.terminalId) return "Shell not started";
  if (state.terminalStatus === "disconnected")
    return "Input resumes after the private host reconnects";
  if (state.terminalStatus === "paused") return "Shell continues while output is paused";
  return state.terminalPty ? "PTY shell" : "Basic shell fallback";
}

function terminalCanPause() {
  return Boolean(
    state.terminalId && (state.terminalStatus === "running" || state.terminalStatus === "paused"),
  );
}

function terminalOutputText() {
  const output = state.terminalOutput.text();
  if (output) return output;
  if (state.terminalStatus === "starting") return "Starting a project shell…\n";
  if (state.terminalStatus === "running") return "Shell connected. Waiting for output…\n";
  if (state.terminalStatus === "paused") return "Output is paused. Resume to follow this shell.\n";
  if (state.terminalStatus === "stopping") return "Stopping the project shell…\n";
  if (state.terminalStatus === "disconnected")
    return "Connection lost. Reconnect to continue this shell.\n";
  if (state.terminalStatus === "exited")
    return "The shell exited. Start a new shell to continue.\n";
  return "Start a terminal when you need direct shell access.\n";
}

function renderTerminal() {
  const root = moduleContent();
  const capability = terminalCapability(state.snapshot);
  if (!capability.available) {
    teardownTerminalResize();
    root.innerHTML = `${viewHeading("Project shell", "Terminal")}${projectTabs("terminal")}${emptyState(">", "Terminal unavailable", capability.reason ?? "The terminal is unavailable on this host.")}`;
    return;
  }
  const terminalKey = `${state.terminalId ?? "stopped"}:${state.terminalStatus}`;
  if (root.querySelector("#terminal-output") && root.dataset.terminalId === terminalKey) {
    updateTerminalControls(root);
    updateTerminalOutput();
    return;
  }
  teardownTerminalResize();
  const active = Boolean(state.terminalId) && terminalIsActive(state.terminalStatus);
  const canSend = terminalInputAvailable();
  const canPause = terminalCanPause();
  const busy = state.terminalActionPending;
  const actionDisabled = busy || !state.connected;
  const action = active
    ? `<button id="stop-terminal" class="danger" ${actionDisabled ? "disabled" : ""}>${state.terminalStatus === "stopping" ? "Stopping…" : "Stop"}</button>`
    : `<button id="start-terminal" class="primary" ${actionDisabled ? "disabled" : ""}>${state.terminalStatus === "starting" ? "Starting…" : "Start shell"}</button>`;
  root.innerHTML = `${viewHeading("Project shell", "Terminal", action)}${projectTabs("terminal")}<section class="terminal-surface" aria-label="Project shell"><div class="terminal-head"><div><strong class="terminal-state" data-state="${escapeHtml(state.terminalStatus)}">${escapeHtml(terminalStatusLabel())}</strong><span class="terminal-mode">${active ? (canSend ? "Input is sent to this project only" : "Input will resume when the shell reconnects") : "Nothing is running"}</span><p class="terminal-capability-note">trusted project · ${terminalModeLabel()}</p></div><div class="terminal-utility"><button id="terminal-follow" type="button" class="quiet-control" aria-pressed="${state.terminalFollow}">${state.terminalFollow ? "Following" : "Follow"}</button><button id="terminal-pause" type="button" class="quiet-control" aria-pressed="${state.terminalPaused}" ${canPause ? "" : "disabled"}>${state.terminalPaused ? "Resume" : "Pause"}</button><button id="terminal-copy" type="button" class="quiet-control">Copy recent output</button><button id="terminal-clear" type="button" class="quiet-control">Clear view</button></div></div><pre id="terminal-output" class="terminal-output" tabindex="0" aria-label="Terminal output; hardware keyboard input is sent to the terminal">${escapeHtml(terminalOutputText())}</pre><div class="terminal-input-dock"><form id="terminal-form" class="terminal-form"><input id="terminal-input" class="field mono" type="text" inputmode="text" enterkeyhint="send" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="${canSend ? "Type a command" : active ? "Waiting for shell connection" : "Start a shell to type commands"}" aria-label="Terminal command" ${canSend ? "" : "disabled"}/><button class="primary" type="submit" ${canSend ? "" : "disabled"}>Send</button><button id="terminal-paste" type="button" class="secondary" ${canSend ? "" : "disabled"}>Paste</button></form><div class="terminal-controls" aria-label="Terminal keys"><div class="terminal-key-grid terminal-key-primary">${terminalKeyButtons(false)}</div><details class="terminal-more"><summary>More terminal keys</summary><div class="terminal-key-grid">${terminalKeyButtons(true)}</div></details></div><p class="terminal-key-hint">Tap a key to send it. Hardware keys work while output is focused.</p></div></section>`;
  root.dataset.terminalId = terminalKey;
  root.querySelector("#start-terminal")?.addEventListener("click", () => void startTerminal());
  root.querySelector("#stop-terminal")?.addEventListener("click", () => void stopTerminal());
  root.querySelector("#terminal-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = root.querySelector("#terminal-input");
    if (input?.value && terminalInputAvailable()) {
      sendTerminalText(`${input.value}\n`);
      input.value = "";
    }
  });
  root.querySelectorAll("[data-terminal-key]").forEach((button) => {
    button.addEventListener("click", () => {
      const key = TERMINAL_KEYS.find((candidate) => candidate.id === button.dataset.terminalKey);
      if (key) sendTerminalText(key.text);
    });
  });
  root.querySelector("#terminal-follow")?.addEventListener("click", () => {
    state.terminalFollow = !state.terminalFollow;
    updateTerminalControls(root);
    updateTerminalOutput(true);
  });
  root.querySelector("#terminal-pause")?.addEventListener("click", () => {
    if (!terminalCanPause()) return;
    state.terminalPaused = !state.terminalPaused;
    state.terminalStatus = state.terminalPaused ? "paused" : "running";
    updateTerminalControls(root);
    if (!state.terminalPaused) updateTerminalOutput(true);
  });
  root.querySelector("#terminal-clear")?.addEventListener("click", () => {
    state.terminalOutput.clear();
    updateTerminalOutput(true);
  });
  root.querySelector("#terminal-copy")?.addEventListener("click", () => void copyTerminalOutput());
  root.querySelector("#terminal-paste")?.addEventListener("click", () => void pasteTerminalInput());
  const output = root.querySelector("#terminal-output");
  if (output) {
    output.scrollTop = output.scrollHeight;
    output.addEventListener("keydown", (event) => {
      const text = terminalTextForKeyboardEvent(event);
      if (text === undefined) return;
      event.preventDefault();
      sendTerminalText(text);
    });
    setupTerminalResize(output);
  }
}

function updateTerminalControls(root) {
  const active = Boolean(state.terminalId) && terminalIsActive(state.terminalStatus);
  const canSend = terminalInputAvailable();
  const follow = root.querySelector("#terminal-follow");
  if (follow instanceof HTMLButtonElement) {
    follow.setAttribute("aria-pressed", String(state.terminalFollow));
    follow.textContent = state.terminalFollow ? "Following" : "Follow";
  }
  const pause = root.querySelector("#terminal-pause");
  if (pause instanceof HTMLButtonElement) {
    pause.setAttribute("aria-pressed", String(state.terminalPaused));
    pause.textContent = state.terminalPaused ? "Resume" : "Pause";
    pause.disabled = !terminalCanPause();
  }
  const terminalState = root.querySelector(".terminal-state");
  if (terminalState) {
    terminalState.textContent = terminalStatusLabel();
    terminalState.dataset.state = state.terminalStatus;
  }
  const mode = root.querySelector(".terminal-capability-note");
  if (mode) mode.textContent = `trusted project · ${terminalModeLabel()}`;
  const input = root.querySelector("#terminal-input");
  if (input instanceof HTMLInputElement) {
    input.disabled = !canSend;
    input.placeholder = canSend
      ? "Type a command"
      : active
        ? "Waiting for shell connection"
        : "Start a shell to type commands";
  }
  const submit = root.querySelector("#terminal-form button[type=submit]");
  if (submit instanceof HTMLButtonElement) submit.disabled = !canSend;
  const paste = root.querySelector("#terminal-paste");
  if (paste instanceof HTMLButtonElement) paste.disabled = !canSend;
  root.querySelectorAll("[data-terminal-key]").forEach((button) => {
    if (button instanceof HTMLButtonElement) button.disabled = !canSend;
  });
}

function terminalInputAvailable() {
  return Boolean(
    state.terminalId &&
    !state.terminalActionPending &&
    terminalCanAcceptInput(
      state.terminalStatus,
      state.connected,
      terminalCapability(state.snapshot).available,
    ),
  );
}

function teardownTerminalResize() {
  state.terminalResizeObserver?.disconnect();
  state.terminalResizeObserver = undefined;
  if (state.terminalResizeTimer !== undefined) clearTimeout(state.terminalResizeTimer);
  state.terminalResizeTimer = undefined;
}

function terminalViewportSize(output) {
  const columns = Math.max(20, Math.min(400, Math.floor(output.clientWidth / 8)));
  const rows = Math.max(5, Math.min(200, Math.floor(output.clientHeight / 20)));
  return output.clientWidth > 0 && output.clientHeight > 0 ? { columns, rows } : undefined;
}

function setupTerminalResize(output) {
  const id = state.terminalId;
  if (!id || !state.terminalPty || typeof ResizeObserver !== "function") return;
  const queueResize = () => {
    if (state.terminalResizeTimer !== undefined) clearTimeout(state.terminalResizeTimer);
    state.terminalResizeTimer = setTimeout(() => {
      state.terminalResizeTimer = undefined;
      if (!terminalInputAvailable() || state.terminalId !== id) return;
      const size = terminalViewportSize(output);
      if (!size) return;
      const sizeKey = `${String(id)}:${String(size.columns)}:${String(size.rows)}`;
      if (state.terminalSize === sizeKey) return;
      state.terminalSize = sizeKey;
      state.terminalResizeChain = state.terminalResizeChain
        .then(() =>
          request("api/terminal", { method: "POST", body: { op: "resize", id, ...size } }),
        )
        .then(() => {
          state.terminalResizeFailureKey = undefined;
          return undefined;
        })
        .catch((error) => {
          const failureKey = `${String(id)}:${String(size.columns)}:${String(size.rows)}`;
          if (state.terminalId === id && state.terminalResizeFailureKey !== failureKey) {
            state.terminalResizeFailureKey = failureKey;
            toast(
              error instanceof Error
                ? error.message
                : "Terminal resize failed; the existing shell size remains in use",
            );
          }
          return undefined;
        });
    }, 120);
  };
  state.terminalResizeObserver = new ResizeObserver(queueResize);
  state.terminalResizeObserver.observe(output);
  queueResize();
}

function updateTerminalOutput(force = false) {
  const output = moduleContent().querySelector("#terminal-output");
  if (!output) return;
  if (state.terminalPaused && !force) return;
  const focused = document.activeElement === output;
  const previousTop = output.scrollTop;
  output.textContent = terminalOutputText();
  if (state.terminalFollow) output.scrollTop = output.scrollHeight;
  else output.scrollTop = previousTop;
  if (focused) output.focus({ preventScroll: true });
}

async function copyTerminalOutput() {
  const text = state.terminalOutput.copyText();
  if (!text) {
    toast("No terminal output to copy");
    return;
  }
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard permission is unavailable");
    await navigator.clipboard.writeText(text);
    toast("Copied recent terminal output");
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not copy terminal output");
  }
}

async function pasteTerminalInput() {
  const input = moduleContent().querySelector("#terminal-input");
  if (!(input instanceof HTMLInputElement)) return;
  try {
    if (!navigator.clipboard?.readText) throw new Error("Clipboard permission is unavailable");
    const text = await navigator.clipboard.readText();
    if (!text) return;
    input.value = `${input.value}${text.replaceAll("\r\n", "\n")}`;
    input.focus();
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not paste from clipboard");
  }
}

function terminalTextForKeyboardEvent(event) {
  if (event.isComposing || event.metaKey) return undefined;
  const special = {
    ArrowLeft: "\u001b[D",
    ArrowUp: "\u001b[A",
    ArrowDown: "\u001b[B",
    ArrowRight: "\u001b[C",
    Escape: "\u001b",
    Tab: event.shiftKey ? "\u001b[Z" : "\t",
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
  if (!id || !terminalInputAvailable() || text === "") return;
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
  if (
    !state.connected ||
    !terminalCapability(state.snapshot).available ||
    state.terminalActionPending ||
    state.terminalId
  )
    return;
  state.terminalActionPending = true;
  state.terminalStatus = "starting";
  state.terminalOutput.clear();
  state.terminalPaused = false;
  state.terminalOutputRevisions.clear();
  renderTerminal();
  try {
    const result = await request("api/terminal", {
      method: "POST",
      body: { op: "start", columns: 100, rows: 28 },
    });
    state.terminalId = result.id;
    state.terminalPty = result.pty;
    state.terminalSize = undefined;
    state.terminalResizeFailureKey = undefined;
    state.terminalStatus = "running";
    if (!result.pty) state.terminalOutput.append("PTY unavailable; using a basic shell stream.\n");
  } catch (error) {
    state.terminalStatus = "disconnected";
    toast(error instanceof Error ? error.message : "Terminal could not start");
  } finally {
    state.terminalActionPending = false;
    renderTerminal();
  }
}

async function stopTerminal() {
  if (!state.connected || !state.terminalId || state.terminalActionPending) return;
  const id = state.terminalId;
  state.terminalActionPending = true;
  state.terminalStatus = "stopping";
  renderTerminal();
  try {
    await request("api/terminal", { method: "POST", body: { op: "stop", id } });
    if (state.terminalId === id) {
      state.terminalId = undefined;
      state.terminalPty = false;
      state.terminalSize = undefined;
      state.terminalResizeFailureKey = undefined;
      state.terminalStatus = "stopped";
    }
  } catch (error) {
    state.terminalStatus = state.terminalPaused ? "paused" : "running";
    toast(error instanceof Error ? error.message : "Terminal could not stop");
  } finally {
    state.terminalActionPending = false;
    renderTerminal();
  }
}

function syncModulePreferences(value, persist = true) {
  if (!isRecord(value)) return;
  const theme =
    value.colorScheme === "dark" ? "dim" : value.colorScheme === "light" ? "light" : "system";
  const next = {
    ...(state.preferences ?? readPreferences()),
    density: value.density === "compact" ? "compact" : "comfortable",
    theme,
  };
  if (persist) savePreferences(next);
  else {
    state.preferences = next;
    applyPreferences();
  }
}

function mountPreferencesModule(root) {
  const slot = root.querySelector("#preferences-module-slot");
  const opens = root.querySelectorAll("[data-open-preferences]");
  const module = state.preferencesModule;
  if (!slot || !module || typeof module.mountPreferences !== "function") return;
  if (!state.preferencesController) {
    const options = {
      document,
      eventTarget: window,
      root: document.documentElement,
      storage: localStorageAdapter(),
      target: slot,
    };
    try {
      state.preferencesController = module.mountPreferences(options);
    } catch (error) {
      try {
        state.preferencesController = module.mountPreferences(slot, options);
      } catch (fallbackError) {
        toast(
          fallbackError instanceof Error
            ? fallbackError.message
            : error instanceof Error
              ? error.message
              : "Preferences module could not mount",
        );
      }
    }
    if (!state.preferencesEventListener) {
      state.preferencesEventListener = (event) => {
        if (event instanceof CustomEvent) syncModulePreferences(event.detail);
      };
      window.addEventListener("sypi-preferences-change", state.preferencesEventListener);
    }
    let localPreferencesExist = false;
    try {
      localPreferencesExist = localStorage.getItem(PREFERENCES_KEY) !== null;
    } catch {
      localPreferencesExist = false;
    }
    if (localPreferencesExist && typeof state.preferencesController?.update === "function") {
      state.preferencesController.update({
        density: state.preferences.density,
        colorScheme:
          state.preferences.theme === "dim"
            ? "dark"
            : state.preferences.theme === "light"
              ? "light"
              : "system",
      });
    } else {
      const initial = state.preferencesController?.get?.();
      if (initial) syncModulePreferences(initial, false);
    }
  }
  opens.forEach((open) =>
    open.addEventListener("click", () => {
      if (typeof state.preferencesController?.show === "function") {
        state.preferencesController.show(open.dataset.openPreferences || "display");
      } else toast("Preferences are unavailable");
    }),
  );
}

function renderSettings() {
  const root = moduleContent();
  const settings = isRecord(state.snapshot.settings) ? state.snapshot.settings : {};
  const rules = Array.isArray(settings.approvalRules) ? settings.approvalRules : [];
  const devices = Array.isArray(state.snapshot.devices) ? state.snapshot.devices : [];
  const preferences = state.preferences ?? readPreferences();
  const install = state.installStatus;
  const push = state.pushStatus;
  const signature = `${settings.exposure}:${settings.port}:${settings.notifyCompletedTurns}:${push?.status}:${push?.reason}:${rules
    .map((rule) => `${rule.id}:${rule.action}:${rule.agent}:${rule.contains}`)
    .join(
      "|",
    )}:${devices.map((device) => `${device.id}:${device.lastSeenAt}`).join("|")}:${JSON.stringify(preferences)}:${JSON.stringify(install)}`;
  if (root.dataset.signature === signature) return;
  root.dataset.signature = signature;
  const installLabel = install?.installed
    ? "Installed on this device"
    : install?.updateReady
      ? "An update is ready"
      : install?.platform === "ios"
        ? "Use Share then Add to Home Screen"
        : install?.promptAvailable
          ? "Ready to install from this browser"
          : "Install from your browser menu when available";
  const offlineLabel =
    install?.serviceWorker === "error"
      ? "Offline support needs attention"
      : install?.offlineReady
        ? "Offline shell ready"
        : "Preparing offline shell";
  root.innerHTML = `${viewHeading("Private host", "Settings")}
    <div class="settings-grid">
      <section class="settings-section" aria-labelledby="host-title"><div class="settings-section-head"><div><p class="eyebrow">Host</p><h2 id="host-title">Private connection</h2></div><span class="settings-status">${settings.exposure === "tailnet" ? "Tailnet only" : "Local only"}</span></div>
        <form id="settings-form" class="settings-group"><label class="settings-row"><span><span class="row-title">Network exposure</span><span class="row-meta">Never public; choose who can reach this host</span></span><select id="setting-exposure"><option value="tailnet" ${settings.exposure === "tailnet" ? "selected" : ""}>Private tailnet</option><option value="local" ${settings.exposure === "local" ? "selected" : ""}>This computer only</option></select></label><label class="settings-row"><span><span class="row-title">Local port</span><span class="row-meta">Restart SyPi after changing the port</span></span><input id="setting-port" class="field settings-value" type="number" min="1024" max="65535" value="${escapeHtml(settings.port ?? "")}" /></label><div class="settings-row"><span><span class="row-title">Completed-turn alerts</span><span class="row-meta" data-push-status>${escapeHtml(pushStatusLabel(push))}</span></span><button class="secondary" type="button" data-push-action ${!push || ["enabling", "disabling", "reload", "unsupported"].includes(push.status) ? "disabled" : ""}>${escapeHtml(pushActionLabel(push))}</button></div><div class="settings-actions"><button class="primary" type="submit">Save host settings</button><span class="settings-note">${settings.exposure === "tailnet" ? "Private Tailscale access" : "Loopback access only"}</span></div></form>
      </section>
      <section class="settings-section" aria-labelledby="install-title"><div class="settings-section-head"><div><p class="eyebrow">App</p><h2 id="install-title">Install & updates</h2></div><span class="settings-status">${install?.installed ? "Installed" : "Browser"}</span></div><div class="settings-group"><div class="settings-row"><span><span class="row-title">${installLabel}</span><span class="row-meta">${offlineLabel}${install?.online === false ? " · offline" : ""}</span></span><button class="secondary" type="button" data-install-action>${install?.updateReady ? "Update" : install?.installed ? "Installed" : "Install"}</button></div></div></section>
      <section class="settings-section" aria-labelledby="display-title"><div class="settings-section-head"><div><p class="eyebrow">Device</p><h2 id="display-title">Shortcuts</h2></div><span class="settings-status">On this device</span></div><form id="preference-form" class="settings-group"><label class="settings-row"><span><span class="row-title">Run summary</span><span class="row-meta">Keep active work visible above the transcript</span></span><input id="pref-run-summary" class="switch" type="checkbox" ${preferences.panels.runSummary ? "checked" : ""}/></label><label class="settings-row"><span><span class="row-title">Approval queue</span><span class="row-meta">Keep requests that need your decision in view</span></span><input id="pref-attention" class="switch" type="checkbox" ${preferences.panels.attention ? "checked" : ""}/></label><label class="settings-row"><span><span class="row-title">Live activity</span><span class="row-meta">Show compact streaming tool status</span></span><input id="pref-activity" class="switch" type="checkbox" ${preferences.panels.activity ? "checked" : ""}/></label><div class="settings-actions"><button class="secondary" type="submit">Save panel preferences</button></div></form><div class="settings-links" aria-label="Device preferences"><button class="settings-link" type="button" data-open-preferences="display">Display</button><button class="settings-link" type="button" data-open-preferences="notifications">Notifications</button><button class="settings-link" type="button" data-open-preferences="read-aloud">Read aloud</button></div><div id="preferences-module-slot"></div></section>
      <section class="settings-section" aria-labelledby="rules-title"><div class="settings-section-head"><div><p class="eyebrow">Safety</p><h2 id="rules-title">Approval rules</h2></div><span class="settings-status">${rules.length} configured</span></div><form id="rule-form" class="settings-group settings-rule-form"><label><span class="field-label">Agent</span><input id="rule-agent" class="field" aria-label="Agent name or wildcard" placeholder="Agent name or *" value="*" /></label><label><span class="field-label">Prompt contains</span><input id="rule-contains" class="field" required aria-label="Permission prompt contains" placeholder="Permission prompt contains" /></label><label><span class="field-label">Decision</span><select id="rule-action" aria-label="Rule decision"><option value="allow">Allow</option><option value="deny">Deny</option></select></label><button class="secondary" type="submit">Add rule</button></form><div class="settings-group settings-list">${rules.map((rule) => `<div class="settings-row"><span><span class="row-title">${escapeHtml(rule.action)} · ${escapeHtml(rule.agent)}</span><span class="row-meta">contains “${escapeHtml(rule.contains)}”</span></span><button class="danger" type="button" data-remove-rule="${escapeHtml(rule.id)}">Remove</button></div>`).join("") || '<p class="subtle settings-empty">No automatic rules. Requests wait for you.</p>'}</div></section>
      <section class="settings-section" aria-labelledby="devices-title"><div class="settings-section-head"><div><p class="eyebrow">Access</p><h2 id="devices-title">Paired devices</h2></div><span class="settings-status">${devices.length} paired</span></div><div class="settings-group settings-list">${devices.map((device) => `<div class="settings-row"><span><span class="row-title">${escapeHtml(device.name)}</span><span class="row-meta">Last seen ${new Date(device.lastSeenAt).toLocaleString()}</span></span><button class="danger" type="button" data-revoke-device="${escapeHtml(device.id)}">Revoke</button></div>`).join("") || '<p class="subtle settings-empty">No other devices are paired.</p>'}</div></section>
    </div>`;
  root.querySelector("#settings-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveSettings({
      ...settings,
      exposure: root.querySelector("#setting-exposure").value,
      port: Number(root.querySelector("#setting-port").value),
      notifyCompletedTurns: settings.notifyCompletedTurns === true,
    });
  });
  root.querySelector("#preference-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    savePreferences({
      density: state.preferences?.density,
      theme: state.preferences?.theme,
      panels: {
        runSummary: root.querySelector("#pref-run-summary").checked,
        attention: root.querySelector("#pref-attention").checked,
        activity: root.querySelector("#pref-activity").checked,
      },
    });
    toast("Device preferences saved");
  });
  root.querySelector("#rule-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const agent = root.querySelector("#rule-agent").value.trim();
    const contains = root.querySelector("#rule-contains").value.trim();
    const action = root.querySelector("#rule-action").value;
    if (contains)
      void saveSettings({
        ...settings,
        approvalRules: [...rules, { id: randomToken(), agent: agent || "*", contains, action }],
      });
  });
  root.querySelectorAll("[data-remove-rule]").forEach((button) =>
    button.addEventListener(
      "click",
      () =>
        void saveSettings({
          ...settings,
          approvalRules: rules.filter((rule) => rule.id !== button.dataset.removeRule),
        }),
    ),
  );
  root
    .querySelectorAll("[data-revoke-device]")
    .forEach((button) =>
      button.addEventListener("click", () => void revokeDevice(button.dataset.revokeDevice)),
    );
  root.querySelector("[data-install-action]")?.addEventListener("click", () => void installApp());
  root
    .querySelector("[data-push-action]")
    ?.addEventListener("click", () => void togglePushAlerts());
  mountPreferencesModule(root);
}

async function saveSettings(settings) {
  try {
    const result = await request("api/settings", { method: "PUT", body: settings });
    if (result.restartRequired) toast("Port saved; restart /remote to apply it");
    await refresh();
    return true;
  } catch (error) {
    toast(error instanceof Error ? error.message : "Settings could not be saved");
    return false;
  }
}

async function revokeDevice(id) {
  const confirmed = await askConfirmation(
    "Revoke device",
    "This device will lose access immediately.",
    "Revoke",
  );
  if (!confirmed) return;
  try {
    await request(`api/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (id === state.identity.device.id) {
      await databaseDelete("state", "identity");
      location.reload();
      return;
    }
    await refresh();
  } catch (error) {
    toast(error instanceof Error ? error.message : "Device could not be revoked");
  }
}

function render() {
  if (!state.snapshot) return;
  renderModelControl();
  if (elements.workspaceName) {
    const cwd = typeof state.snapshot.session?.cwd === "string" ? state.snapshot.session.cwd : "";
    elements.workspaceName.textContent = cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "Workspace";
  }
  if (elements.sessionName)
    elements.sessionName.textContent = state.snapshot.session.name || "Untitled session";
  renderSessions();
  renderNavigation();
  const moduleId = routeModuleId();
  elements.content.classList.toggle("work-content", moduleId === "work");
  if (moduleId !== "work") elements.content.classList.remove("work-details-open");
  const root = moduleRoot(moduleId);
  const routeChanged = state.activeModuleId !== moduleId || state.activeModuleRoot !== root;
  if (routeChanged && state.activeModuleId === "project:changes") destroyDiffViewer();
  if (routeChanged && state.activeModuleId === "project:artifacts") destroyContentViewer();
  if (routeChanged && state.activeModuleId === "project:terminal") teardownTerminalResize();
  state.activeModuleId = moduleId;
  state.activeModuleRoot = root;
  if (routeChanged) {
    if (elements.routeStatus) elements.routeStatus.textContent = `${routeAnnouncement()} view`;
    elements.content.replaceChildren(root);
    state.moduleSignatures.delete(moduleId);
    if (document.activeElement === document.body || document.activeElement === elements.content) {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => elements.content.focus({ preventScroll: true }));
      } else elements.content.focus({ preventScroll: true });
    }
  }
  void updateActiveModule(moduleForRoute(moduleId), root);
}

function routeAnnouncement() {
  if (state.route === "runs") return "Runs";
  if (state.route === "more") return "Settings";
  if (state.route === "project") {
    return (
      {
        changes: "Changes",
        files: "Files",
        artifacts: "Output",
        terminal: "Terminal",
      }[state.projectTab] ?? "Project"
    );
  }
  return "Work";
}

function renderNavigation() {
  const available = NAV.filter(([, , , capability]) => capabilityValue(capability));
  const html = available
    .map(
      ([route, label, path]) =>
        `<a class="nav-item" href="#${route}" ${state.route === route ? 'aria-current="page"' : ""}><svg class="nav-symbol" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"/></svg><span>${escapeHtml(label)}</span></a>`,
    )
    .join("");
  if (elements.desktopNav && elements.desktopNav.dataset.markup !== html) {
    elements.desktopNav.innerHTML = html;
    elements.desktopNav.dataset.markup = html;
  }
  if (elements.mobileNav && elements.mobileNav.dataset.markup !== html) {
    elements.mobileNav.innerHTML = html;
    elements.mobileNav.dataset.markup = html;
  }
}

async function refresh(reason = "manual") {
  state.refreshReasons.add(reason);
  if (state.refreshTimer !== undefined) {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = undefined;
  }
  if (state.refreshPromise) {
    state.refreshQueued = true;
    return state.refreshPromise;
  }
  state.refreshReasons.clear();
  state.refreshPromise = (async () => {
    try {
      const next = await request("api/snapshot");
      if (!isRecord(next) || !isRecord(next.session))
        throw new Error("snapshot response was invalid");
      const adopted = adoptSnapshot(next);
      if (!adopted) return;
      setConnection(true);
      render();
      void loadModelCatalog();
    } catch (error) {
      setConnection(false);
      toast(error instanceof Error ? error.message : "Snapshot refresh failed");
    } finally {
      state.refreshPromise = undefined;
      if (state.refreshQueued) {
        state.refreshQueued = false;
        scheduleRefresh("queued", 0);
      }
    }
  })();
  return state.refreshPromise;
}

function adoptSnapshot(next) {
  const nextSession = next.session;
  const nextId = typeof nextSession?.id === "string" ? nextSession.id : "__pending__";
  if (state.pendingSessionId !== undefined && state.pendingSessionId !== nextId) return false;
  const previousId = state.snapshot?.session?.id;
  const sessionChanged = previousId !== nextId;
  const incoming = Array.isArray(nextSession?.entries) ? nextSession.entries : [];
  const window = nextSession?.entryWindow;
  if (sessionChanged) {
    state.modelCatalog = undefined;
    state.modelCatalogStatus = "idle";
    state.modelCatalogSessionId = undefined;
    state.modelCatalogRequest = undefined;
    state.modelFilter = "";
    state.modelSelectionError = undefined;
    if (activateSessionState(nextId) === undefined) {
      toast("Finish another active session before switching to this one");
      return false;
    }
    state.uploadController = uploadControllerStore.activate(nextId);
    state.transcriptSignature = "";
    state.messageRenderCache.clear();
  } else if (sessionStateStore.activeId() === undefined) {
    activateSessionState(nextId);
  }
  state.snapshot = next;
  if (state.pendingSessionId === nextId) state.pendingSessionId = undefined;
  const streamKey = state.streamMessageKey;
  const streamSend =
    streamKey === undefined
      ? undefined
      : [...state.sendStates.values()].find((send) => send.assistantMessageKey === streamKey);
  const streamPersisted =
    streamKey !== undefined &&
    (incoming.some((entry) => isRecord(entry) && String(entry.id ?? "") === streamKey) ||
      (state.streamMessageEnded &&
        state.streamMessage !== undefined &&
        streamSend !== undefined &&
        incoming.some((entry) =>
          matchesPersistedStreamMessage(state.streamMessage, entry, streamSend.baselineIds),
        )));
  if (state.streamMessageEnded && streamPersisted) {
    state.streamMessage = undefined;
    state.streamMessageKey = undefined;
    state.streamMessageEnded = false;
    invalidateMessageProjection();
  }
  if (
    !window ||
    !Number.isInteger(window.start) ||
    !Number.isInteger(window.total) ||
    sessionChanged ||
    state.loadedEntries.length === 0
  ) {
    setSessionEntries(
      incoming,
      Number.isInteger(window?.start) ? window.start : 0,
      Number.isInteger(window?.total) ? window.total : incoming.length,
    );
    return true;
  }
  mergeEntryWindow(incoming, window.start, window.total);
  return true;
}

function scheduleRefresh(reason = "event", delay = 120) {
  state.refreshReasons.add(reason);
  const nextDue = Date.now() + Math.max(0, delay);
  if (state.refreshTimer !== undefined && state.refreshDueAt <= nextDue) return;
  if (state.refreshTimer !== undefined) clearTimeout(state.refreshTimer);
  state.refreshDueAt = nextDue;
  state.refreshTimer = setTimeout(
    () => {
      state.refreshTimer = undefined;
      state.refreshDueAt = 0;
      void refresh(reason);
    },
    Math.max(0, delay),
  );
}

function setConnection(connected) {
  const terminalStatus = state.terminalStatus;
  state.connected = connected;
  if (
    state.terminalId &&
    !connected &&
    (state.terminalStatus === "running" || state.terminalStatus === "paused")
  ) {
    state.terminalStatus = "disconnected";
  } else if (state.terminalId && connected && state.terminalStatus === "disconnected") {
    state.terminalStatus = state.terminalPaused ? "paused" : "running";
  }
  elements.connectionDot.className = `connection-dot ${connected ? "live" : "offline"}`;
  elements.connectionLabel.textContent = connected ? "Live" : "Offline";
  if (
    terminalStatus !== state.terminalStatus &&
    state.route === "project" &&
    state.projectTab === "terminal" &&
    state.activeModuleId === "project:terminal"
  ) {
    renderTerminal();
  }
}

function scheduleTransientRender(sessionId = sessionStateStore.activeId()) {
  if (sessionId !== sessionStateStore.activeId()) return;
  if (state.transientRenderFrame !== undefined) return;
  const renderFrame = () => {
    state.transientRenderFrame = undefined;
    if (state.route === "work" && state.activeModuleId === "work") {
      renderWork();
    } else if (state.route === "runs" && state.activeModuleId === "runs") {
      renderAgents();
    }
  };
  state.transientRenderFrame =
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(renderFrame)
      : setTimeout(renderFrame, 16);
}

function revealLatestTranscript() {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const transcript = state.workView?.querySelector("#transcript");
      if (transcript) transcript.scrollTop = transcript.scrollHeight;
    });
  });
}

function messageFromEventPayload(payload) {
  if (!isRecord(payload) || !isRecord(payload.message)) return undefined;
  const message = payload.message;
  if (typeof message.role !== "string" || message.content === undefined) return undefined;
  return message;
}

function eventSessionId(event) {
  const payload = isRecord(event?.payload) ? event.payload : undefined;
  const message = isRecord(payload?.message) ? payload.message : undefined;
  const candidates = [payload?.sessionId, payload?.session?.id, message?.sessionId];
  return candidates.find((value) => typeof value === "string" && value !== "");
}

function applyMessageDelta(type, payload, fallbackKey, sessionId = sessionStateStore.activeId()) {
  const message = messageFromEventPayload(payload);
  if (!message || sessionId === undefined) return false;
  const session = sessionStateFor(sessionId);
  if (session === undefined) return false;
  const messageId = typeof message.id === "string" ? message.id : undefined;
  const failure = failureForMessage({
    errorMessage: typeof message.errorMessage === "string" ? message.errorMessage : undefined,
    stopReason: typeof message.stopReason === "string" ? message.stopReason : undefined,
  });
  const eventMessageKey =
    messageId ??
    (type === "message.ended" && failure
      ? terminalFailureEventKey(
          session.eventMessages,
          session.sendStates,
          message,
          fallbackKey ?? `stream-${state.eventRevision}`,
        )
      : (session.streamMessageKey ?? fallbackKey ?? `stream-${state.eventRevision}`));
  if (type === "message.ended" && failure) {
    session.eventMessages.set(eventMessageKey, message);
    session.streamMessage = undefined;
    session.streamMessageKey = undefined;
    session.streamMessageEnded = false;
    session.transcriptFollowBottom = true;
    while (session.eventMessages.size > 64) {
      const oldest = session.eventMessages.keys().next().value;
      if (oldest === undefined) break;
      session.eventMessages.delete(oldest);
    }
  } else {
    session.streamMessageKey = eventMessageKey;
    session.streamMessage = message;
    session.streamMessageEnded = type === "message.ended";
  }
  if (type === "message.ended") {
    reconcileSendStates(session.sendStates, [
      ...(session.remoteMessageRows ?? []),
      {
        messageKey: eventMessageKey,
        role: message.role ?? "assistant",
        text: contentText(message.content),
        transient: false,
        errorMessage: typeof message.errorMessage === "string" ? message.errorMessage : undefined,
        stopReason: typeof message.stopReason === "string" ? message.stopReason : undefined,
      },
    ]);
    if (failure) restoreFailedSendDrafts(session);
  }
  invalidateSessionMessageProjection(session);
  session.transcriptSignature = "";
  scheduleTransientRender(sessionId);
  if (type === "message.ended" && failure && sessionId === sessionStateStore.activeId())
    revealLatestTranscript();
  return true;
}

function applyToolDelta(type, payload, sessionId = sessionStateStore.activeId()) {
  if (!isRecord(payload)) return;
  if (sessionId === undefined) return;
  const session = sessionStateFor(sessionId);
  if (session === undefined) return;
  const id = typeof payload.toolCallId === "string" ? payload.toolCallId : "unknown";
  if (type === "tool.ended") {
    const current = session.liveActivity.get(id);
    if (current) {
      current.status = payload.isError === true ? "failed" : "complete";
      current.preview = payload.result;
      scheduleTransientRender(sessionId);
      setTimeout(() => {
        if (session.liveActivity.get(id) === current) {
          session.liveActivity.delete(id);
          scheduleTransientRender(sessionId);
        }
      }, 1_800);
    }
    return;
  }
  const current = session.liveActivity.get(id) ?? {
    id,
    toolName: typeof payload.toolName === "string" ? payload.toolName : "Tool",
    status: "running",
    preview: undefined,
  };
  current.toolName = typeof payload.toolName === "string" ? payload.toolName : current.toolName;
  current.status = type === "tool.updated" ? "streaming" : "running";
  current.preview = payload.partialResult ?? payload.args;
  session.liveActivity.set(id, current);
  const entries = [...session.liveActivity.entries()];
  if (entries.length > TRANSCRIPT_MAX_ACTIVITY) session.liveActivity.delete(entries[0][0]);
  scheduleTransientRender(sessionId);
}

async function eventLoop() {
  while (state.identity) {
    try {
      const path = `api/events?after=${state.eventRevision}`;
      const url = apiUrl(path);
      const headers = await signedHeaders("GET", url, "");
      const response = await fetch(url, { headers, cache: "no-store" });
      if (response.status === 401) {
        await handleAuthorizationRequired(response.status);
        return;
      }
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
    if (event.type === "terminal.output") {
      if (typeof event.payload?.id !== "string" || event.payload.id !== state.terminalId) return;
      const revision = event.revision;
      if (typeof revision === "number" && state.terminalOutputRevisions.has(revision)) return;
      if (typeof revision === "number") {
        state.terminalOutputRevisions.add(revision);
        if (state.terminalOutputRevisions.size > 512) {
          const oldest = state.terminalOutputRevisions.values().next().value;
          if (typeof oldest === "number") state.terminalOutputRevisions.delete(oldest);
        }
      }
      if (typeof event.payload.text === "string") state.terminalOutput.append(event.payload.text);
      if (state.route === "project" && state.projectTab === "terminal") updateTerminalOutput();
      return;
    }
    if (event.type === "terminal.exit") {
      if (typeof event.payload?.id !== "string" || event.payload.id !== state.terminalId) return;
      state.terminalOutput.append(`\n[process exited ${event.payload.code}]\n`);
      state.terminalId = undefined;
      state.terminalPty = false;
      state.terminalSize = undefined;
      state.terminalResizeFailureKey = undefined;
      state.terminalStatus = "exited";
      state.terminalActionPending = false;
      if (state.route === "project" && state.projectTab === "terminal") renderTerminal();
      return;
    }
    if (event.type === "message.updated" || event.type === "message.ended") {
      const sessionId = eventSessionId(event);
      if (sessionId !== undefined) {
        applyMessageDelta(
          event.type,
          event.payload,
          `${event.type}-${event.revision ?? state.eventRevision}`,
          sessionId,
        );
        if (sessionId === state.snapshot?.session?.id) scheduleRefresh("stream", 600);
      } else scheduleRefresh("stream", 600);
      return;
    }
    if (
      event.type === "tool.started" ||
      event.type === "tool.updated" ||
      event.type === "tool.ended"
    ) {
      const sessionId = eventSessionId(event);
      if (sessionId !== undefined) applyToolDelta(event.type, event.payload, sessionId);
      if (sessionId === state.snapshot?.session?.id) {
        if (event.type === "tool.updated") scheduleRefresh("stream", 600);
        else scheduleRefresh("event", 100);
      } else if (sessionId === undefined) scheduleRefresh("event", 100);
      return;
    }
    scheduleRefresh("event", 100);
  } catch {
    scheduleRefresh("event", 100);
  }
}

function toast(message) {
  toastVersion += 1;
  const version = toastVersion;
  if (toastTimeout !== undefined) clearTimeout(toastTimeout);
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = message;
  elements.toasts.replaceChildren(item);
  toastTimeout = setTimeout(() => {
    if (version !== toastVersion) return;
    elements.toasts.replaceChildren();
    toastTimeout = undefined;
  }, 5_000);
}

function focusableIn(dialog) {
  return [
    ...dialog.querySelectorAll(
      'button, input, textarea, select, a[href], [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((candidate) => !candidate.disabled && candidate.getClientRects().length > 0);
}

function configureDialog(dialog) {
  if (!dialog || dialog.dataset.focusReady === "true") return;
  dialog.dataset.focusReady = "true";
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const focusable = focusableIn(dialog);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  dialog.addEventListener("close", () => {
    const focusTarget = state.dialogReturnFocus;
    state.dialogReturnFocus = undefined;
    if (focusTarget?.isConnected) focusTarget.focus({ preventScroll: true });
  });
}

function showAccessibleDialog(dialog) {
  if (!dialog) return;
  configureDialog(dialog);
  state.dialogReturnFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  if (!dialog.open) dialog.showModal();
  const focusable = focusableIn(dialog);
  if (focusable.length > 0) focusable[0].focus({ preventScroll: true });
}

function closeAccessibleDialog(dialog) {
  if (dialog?.open) dialog.close();
}

function ensureActionDialog() {
  if (state.actionDialog) return state.actionDialog;
  const dialog = document.createElement("dialog");
  dialog.className = "sheet action-dialog";
  dialog.setAttribute("aria-labelledby", "action-dialog-title");
  dialog.setAttribute("aria-describedby", "action-dialog-description");
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const input = form.querySelector("input, textarea");
    state.dialogResult =
      input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement
        ? input.value
        : true;
    dialog.close("submit");
  });
  dialog.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-dialog-cancel]")) {
      state.dialogResult = undefined;
      dialog.close("cancel");
    }
  });
  dialog.addEventListener("close", () => {
    const result = dialog.returnValue === "submit" ? state.dialogResult : undefined;
    const resolve = state.dialogResolve;
    state.dialogResolve = undefined;
    state.dialogResult = undefined;
    resolve?.(result);
  });
  document.body.append(dialog);
  configureDialog(dialog);
  state.actionDialog = dialog;
  return dialog;
}

function askInput(title, description, label, initial = "") {
  const dialog = ensureActionDialog();
  closeAccessibleDialog(dialog);
  dialog.innerHTML = `<div class="sheet-head"><div><h2 id="action-dialog-title">${escapeHtml(title)}</h2><p id="action-dialog-description" class="subtle">${escapeHtml(description)}</p></div><button class="icon-button" type="button" data-dialog-cancel aria-label="Close dialog"><span aria-hidden="true">×</span></button></div><form method="dialog"><label class="field-label" for="action-dialog-input">${escapeHtml(label)}</label><input id="action-dialog-input" class="field" required value="${escapeHtml(initial)}" /><div class="composer-actions"><button class="secondary" type="button" data-dialog-cancel>Cancel</button><button class="primary" type="submit">Continue</button></div></form>`;
  return new Promise((resolve) => {
    state.dialogResolve = resolve;
    showAccessibleDialog(dialog);
    dialog.querySelector("#action-dialog-input")?.focus({ preventScroll: true });
  });
}

function askConfirmation(title, description, confirmLabel = "Confirm") {
  const dialog = ensureActionDialog();
  closeAccessibleDialog(dialog);
  dialog.innerHTML = `<div class="sheet-head"><div><h2 id="action-dialog-title">${escapeHtml(title)}</h2><p id="action-dialog-description" class="subtle">${escapeHtml(description)}</p></div><button class="icon-button" type="button" data-dialog-cancel aria-label="Close dialog"><span aria-hidden="true">×</span></button></div><form method="dialog"><div class="composer-actions"><button class="secondary" type="button" data-dialog-cancel>Cancel</button><button class="primary" type="submit">${escapeHtml(confirmLabel)}</button></div></form>`;
  return new Promise((resolve) => {
    state.dialogResolve = (result) => resolve(result === true);
    state.dialogResult = true;
    showAccessibleDialog(dialog);
  });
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
  return "Pairing failed. Check the private network connection, then retry pairing.";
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
  void loadOptionalModules();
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

function renderSessionRows(target, compact) {
  const sessions = state.snapshot?.session?.sessions ?? [];
  if (!target) return;
  const markup = sessions.length
    ? sessions
        .map((session) => {
          const indicators = sessionIndicators(session.id);
          const active = session.id === state.snapshot?.session?.id;
          return `<button class="session-row${compact ? " session-rail-row" : ""}${active ? " is-active" : ""}" type="button" data-session-path="${escapeHtml(session.path)}" aria-pressed="${active}"><span class="session-row-copy"><span class="row-title">${escapeHtml(sessionTitle(session))}</span><span class="row-meta">${escapeHtml(sessionMetadata(session))}</span>${indicators}</span><span class="session-row-arrow" aria-hidden="true">&gt;</span></button>`;
        })
        .join("")
    : `<p class="subtle${compact ? " session-rail-empty" : ""}">${compact ? "No sessions" : "No other sessions in this project."}</p>`;
  if (target.dataset.markup === markup) return;
  target.innerHTML = markup;
  target.dataset.markup = markup;
  target
    .querySelectorAll("[data-session-path]")
    .forEach((button) =>
      button.addEventListener("click", () => void switchSession(button.dataset.sessionPath)),
    );
}

function renderSessions() {
  renderSessionRows(elements.sessionList, false);
  renderSessionRows(elements.sessionRailList, true);
}

function sessionIndicators(id) {
  const session = existingSessionStateFor(id);
  if (!session) return "";
  const { unread, running, error } = sessionIndicator(session);
  const labels = [
    ...(running ? ['<span class="session-indicator running">Running</span>'] : []),
    ...(unread > 0 ? [`<span class="session-indicator unread">${unread} unread</span>`] : []),
    ...(error ? ['<span class="session-indicator error">Error</span>'] : []),
  ];
  return labels.length ? `<span class="session-indicators">${labels.join("")}</span>` : "";
}

async function switchSession(path) {
  stopSpeaking();
  try {
    const sessionId = state.snapshot?.session?.id;
    const result = await request("api/sessions/switch", {
      method: "POST",
      body: { path, ...(sessionId === undefined ? {} : { sessionId }) },
    });
    if (typeof result.sessionId === "string") state.pendingSessionId = result.sessionId;
    elements.sessionDialog.close();
    await refresh("session-switch");
    if (
      state.pendingSessionId !== undefined &&
      state.snapshot?.session?.id !== state.pendingSessionId
    ) {
      await refresh("session-switch-confirm");
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : "Session could not be switched");
  }
}

function syncVisualViewport() {
  const viewport = window.visualViewport;
  const height = viewport?.height ?? window.innerHeight;
  const keyboardInset = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0));
  setExternalStyle(document.documentElement, "--visual-viewport-height", `${height}px`, "viewport");
  setExternalStyle(document.documentElement, "--keyboard-inset", `${keyboardInset}px`, "viewport");
  document.documentElement.dataset.keyboard = keyboardInset > 0 ? "open" : "closed";
  const active = document.activeElement;
  if (
    keyboardInset > 0 &&
    active instanceof HTMLElement &&
    ["INPUT", "TEXTAREA"].includes(active.tagName)
  ) {
    const reveal = () => active.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(reveal);
    else reveal();
  }
}

function navigateByOffset(offset) {
  const routes = NAV.filter(([, , , capability]) => capabilityValue(capability));
  const currentIndex = routes.findIndex(([route]) => route === state.route);
  const nextIndex = currentIndex < 0 ? 0 : (currentIndex + offset + routes.length) % routes.length;
  const nextRoute = routes[nextIndex]?.[0];
  if (nextRoute) location.hash = `#${nextRoute}`;
}

function handleGlobalKeyboard(event) {
  if (event.defaultPrevented || event.key === "Tab") return;
  if (state.actionDialog?.open || elements.sessionDialog?.open) return;
  const target = event.target;
  const editable =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable);
  if (editable) return;
  if (event.altKey && event.key === "ArrowLeft") {
    event.preventDefault();
    navigateByOffset(-1);
  } else if (event.altKey && event.key === "ArrowRight") {
    event.preventDefault();
    navigateByOffset(1);
  }
}

state.preferences = readPreferences();
applyPreferences();
installRemoteRegistry();
registerBuiltinModules();

syncVisualViewport();
window.visualViewport?.addEventListener("resize", syncVisualViewport);
window.visualViewport?.addEventListener("scroll", syncVisualViewport);
window.addEventListener("resize", syncVisualViewport);
window.addEventListener("keydown", handleGlobalKeyboard);
window.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const action = event.target.closest("[data-action]");
  if (!action) return;
  const id = action.getAttribute("data-action");
  if (!id) return;
  event.preventDefault();
  void runRegisteredAction(id, action.getAttribute("data-action-payload"));
});

window.addEventListener("hashchange", () => {
  stopSpeaking();
  state.route = routeFromHash();
  render();
  if (document.activeElement === document.body) elements.content?.focus({ preventScroll: true });
});
window.addEventListener("online", () => {
  void flushQueue();
  void refresh();
});
window.addEventListener("offline", () => setConnection(false));
elements.installButton.addEventListener("click", () => void installApp());

async function installApp() {
  const controller = state.installController;
  if (!controller) {
    toast("Install status is still loading");
    return;
  }
  if (state.installStatus?.updateReady) {
    const result = await controller.activateUpdate();
    if (!result.ok)
      toast(
        result.reason === "pending-work"
          ? "Finish the current turn before updating"
          : "Update is not ready",
      );
    return;
  }
  const result = await controller.install();
  if (result.reason === "ios-guidance") {
    toast("On iPhone or iPad, use Share then Add to Home Screen");
  } else if (result.reason === "install-unavailable") {
    toast("Use your browser menu to install SyPi");
  }
}

elements.commandPaletteEntry?.addEventListener("click", openCommandPalette);
elements.mobileCommandPaletteEntry?.addEventListener("click", openCommandPalette);
elements.railNewSession?.addEventListener("click", () => void createSession());
elements.notifyButton.addEventListener("click", () => void togglePushAlerts());
elements.sessionButton.addEventListener("click", () => {
  renderSessions();
  showAccessibleDialog(elements.sessionDialog);
});
configureDialog(elements.sessionDialog);
elements.sessionDialog
  .querySelector("[data-close-dialog]")
  .addEventListener("click", () => closeAccessibleDialog(elements.sessionDialog));
elements.newSession.addEventListener("click", () => void createSession());
elements.modelButton.addEventListener("click", () => {
  state.modelFilter = "";
  state.modelSelectionError = undefined;
  renderModelPicker();
  showAccessibleDialog(elements.modelDialog);
  void loadModelCatalog(true);
});
configureDialog(elements.modelDialog);
elements.modelDialog
  .querySelector("[data-close-model-dialog]")
  .addEventListener("click", () => closeAccessibleDialog(elements.modelDialog));
elements.modelFilter.addEventListener("input", () => {
  state.modelFilter = elements.modelFilter.value;
  renderModelList();
});
elements.modelRetry.addEventListener("click", () => void loadModelCatalog(true));
elements.modelList.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const option = event.target.closest("[data-model-provider][data-model-id]");
  if (!(option instanceof HTMLButtonElement) || option.disabled) return;
  const provider = option.dataset.modelProvider;
  const id = option.dataset.modelId;
  if (provider && id) void selectModel(provider, id);
});

async function createSession() {
  try {
    const result = await request("api/sessions/new", { method: "POST", body: {} });
    if (typeof result.sessionId === "string") state.pendingSessionId = result.sessionId;
    elements.sessionDialog.close();
    await refresh("session-new");
    if (
      state.pendingSessionId !== undefined &&
      state.snapshot?.session?.id !== state.pendingSessionId
    ) {
      await refresh("session-new-confirm");
    }
  } catch (error) {
    toast(error.message);
  }
}
elements.pairForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  void pairDevice();
});

const pairingUrl = new URL(location.href);
const pairingTicket =
  new URLSearchParams(pairingUrl.hash.slice(1)).get("pair") ??
  pairingUrl.searchParams.get("pair") ??
  "";
if (pairingTicket) {
  pairingUrl.searchParams.delete("pair");
  pairingUrl.hash = "pairing";
  history.replaceState(null, "", `${pairingUrl.pathname}${pairingUrl.search}${pairingUrl.hash}`);
}
state.identity = await databaseGet("state", "identity");
if (pairingTicket) {
  elements.pairing.hidden = false;
  if (elements.deviceName && elements.deviceName.value === "") {
    elements.deviceName.value = navigator.platform || "browser";
  }
  void loadOptionalModules().then(() => {
    if (!mountOnboardingPairing()) void pairDevice();
    return undefined;
  });
} else if (state.identity) {
  showApp();
} else {
  elements.unpaired.hidden = false;
  void loadOptionalModules().then(() => {
    mountOnboardingGate();
    return undefined;
  });
}
