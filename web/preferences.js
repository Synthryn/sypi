const STORAGE_KEY = "sypi-pwa-preferences";
const VERSION = 1;

const defaults = Object.freeze({
  density: "comfortable",
  textSize: "medium",
  codeFontSize: "medium",
  colorScheme: "system",
  reducedMotion: "system",
  messageWrapping: "wrap",
  diffMode: "unified",
  diffWhitespace: "show",
  notifications: "default",
  tts: "default",
});

const choices = Object.freeze({
  density: ["compact", "comfortable", "spacious"],
  textSize: ["small", "medium", "large"],
  codeFontSize: ["small", "medium", "large"],
  colorScheme: ["system", "light", "dark"],
  reducedMotion: ["system", "reduce", "normal"],
  messageWrapping: ["wrap", "nowrap"],
  diffMode: ["unified", "split"],
  diffWhitespace: ["show", "hide"],
  notifications: ["default", "on", "off"],
  tts: ["default", "on", "off"],
});

const cssValues = Object.freeze({
  density: { compact: "0.5rem", comfortable: "0.75rem", spacious: "1rem" },
  textSize: { small: "0.875rem", medium: "1rem", large: "1.125rem" },
  codeFontSize: { small: "0.8125rem", medium: "0.9375rem", large: "1.0625rem" },
});

function mediaMatches(query, media) {
  return Boolean(media?.(query).matches);
}

function isChoice(key, value) {
  return typeof value === "string" && choices[key].includes(value);
}

function narrow(values) {
  const next = { ...defaults };
  if (values === null || typeof values !== "object" || Array.isArray(values)) return next;
  for (const key of Object.keys(defaults)) {
    const value = values[key];
    if (isChoice(key, value)) next[key] = value;
  }
  return next;
}

function savedValues(parsed) {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
  if (parsed.version === VERSION) return narrow(parsed.values);
  if (parsed.version === 0 || parsed.version === undefined) return narrow(parsed);
  return defaults;
}

function storageFor(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function getPreferences(storage) {
  const target = storageFor(storage);
  if (!target) return { ...defaults };
  try {
    const saved = target.getItem(STORAGE_KEY);
    return saved === null ? { ...defaults } : { ...savedValues(JSON.parse(saved)) };
  } catch {
    return { ...defaults };
  }
}

function savePreferences(values, storage) {
  const target = storageFor(storage);
  if (!target) return;
  try {
    target.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, values }));
  } catch {
    // Preferences remain usable when browser storage is unavailable.
  }
}

export function applyPreferences(values, options = {}) {
  const preferences = narrow(values);
  const root = options.root ?? globalThis.document?.documentElement;
  const media = options.matchMedia ?? globalThis.matchMedia?.bind(globalThis);
  const theme =
    preferences.colorScheme === "system"
      ? mediaMatches("(prefers-color-scheme: dark)", media)
        ? "dark"
        : "light"
      : preferences.colorScheme;
  const motion =
    preferences.reducedMotion === "system"
      ? mediaMatches("(prefers-reduced-motion: reduce)", media)
        ? "reduce"
        : "normal"
      : preferences.reducedMotion;

  if (!root) return preferences;
  root.dataset.colorScheme = theme;
  root.dataset.reducedMotion = motion;
  root.dataset.messageWrapping = preferences.messageWrapping;
  root.dataset.diffMode = preferences.diffMode;
  root.dataset.diffWhitespace = preferences.diffWhitespace;
  root.dataset.notifications = preferences.notifications;
  root.dataset.tts = preferences.tts;
  root.style.setProperty("--sypi-density-space", cssValues.density[preferences.density]);
  root.style.setProperty("--sypi-text-size", cssValues.textSize[preferences.textSize]);
  root.style.setProperty("--sypi-code-font-size", cssValues.codeFontSize[preferences.codeFontSize]);
  return preferences;
}

function optionLabel(value) {
  return value.replaceAll("-", " ");
}

export function mountPreferences(options = {}) {
  const document = options.document ?? globalThis.document;
  if (!document) throw new Error("preferences require a document");
  const storage = options.storage;
  const eventTarget = options.eventTarget ?? globalThis.window;
  let returnFocus = options.returnFocus ?? document.activeElement;
  let values = applyPreferences(getPreferences(storage), options);
  let queued = false;

  const sheet = document.createElement("section");
  sheet.className = "sypi-preferences";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-labelledby", "sypi-preferences-title");
  sheet.hidden = true;

  const heading = document.createElement("h2");
  heading.id = "sypi-preferences-title";
  heading.textContent = "Preferences";
  sheet.append(heading);

  const controls = new Map();
  for (const key of Object.keys(defaults)) {
    const label = document.createElement("label");
    label.textContent = optionLabel(key);
    const select = document.createElement("select");
    select.name = key;
    select.setAttribute("aria-label", optionLabel(key));
    for (const value of choices[key]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = optionLabel(value);
      select.append(option);
    }
    select.value = values[key];
    select.addEventListener("change", () => update({ [key]: select.value }));
    label.append(select);
    sheet.append(label);
    controls.set(key, select);
  }

  const actions = document.createElement("div");
  actions.className = "sypi-preferences-actions";
  const reset = document.createElement("button");
  reset.type = "button";
  reset.textContent = "Reset preferences";
  reset.addEventListener("click", () => update(defaults));
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  close.addEventListener("click", hide);
  actions.append(reset, close);
  sheet.append(actions);
  sheet.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      hide();
    }
  });
  document.body.append(sheet);

  function dispatch() {
    queued = false;
    eventTarget?.dispatchEvent(
      new CustomEvent("sypi-preferences-change", { detail: { ...values } }),
    );
  }

  function update(patch) {
    values = applyPreferences({ ...values, ...patch }, options);
    savePreferences(values, storage);
    for (const [key, control] of controls) control.value = values[key];
    if (!queued) {
      queued = true;
      queueMicrotask(dispatch);
    }
    return { ...values };
  }

  function show() {
    returnFocus = options.returnFocus ?? document.activeElement;
    sheet.hidden = false;
    controls.values().next().value?.focus();
  }

  function hide() {
    sheet.hidden = true;
    if (typeof returnFocus?.focus === "function") returnFocus.focus();
  }

  return Object.freeze({ element: sheet, get: () => ({ ...values }), update, show, hide });
}
