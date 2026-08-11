import { preferenceStatusCopy } from "./error-copy.js";

const STORAGE_KEY = "sypi-pwa-preferences";
const VERSION = 2;
const MAX_VOICE_VALUE_LENGTH = 240;
const MAX_PREVIEW_TEXT_LENGTH = 180;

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
  ttsVoice: "",
  ttsRate: 1,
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

const displayKeys = Object.freeze([
  "density",
  "textSize",
  "codeFontSize",
  "colorScheme",
  "reducedMotion",
  "messageWrapping",
  "diffMode",
  "diffWhitespace",
]);

const preferenceSections = Object.freeze([
  { key: "display", label: "Display" },
  { key: "notifications", label: "Notifications" },
  { key: "read-aloud", label: "Read aloud" },
]);

const rateChoices = Object.freeze([0.75, 0.9, 1, 1.1, 1.25]);
const cssValues = Object.freeze({
  density: { compact: "0.5rem", comfortable: "0.75rem", spacious: "1rem" },
  textSize: { small: "0.875rem", medium: "1rem", large: "1.125rem" },
  codeFontSize: { small: "0.8125rem", medium: "0.9375rem", large: "1.0625rem" },
});

function mediaMatches(query, media) {
  return Boolean(media?.(query).matches);
}

function isChoice(key, value) {
  const allowed = choices[key];
  return Array.isArray(allowed) && typeof value === "string" && allowed.includes(value);
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function boundedVoice(value) {
  return typeof value === "string" && value.length <= MAX_VOICE_VALUE_LENGTH ? value : undefined;
}

function narrow(values) {
  const next = { ...defaults };
  if (values === null || typeof values !== "object" || Array.isArray(values)) return next;
  for (const key of Object.keys(defaults)) {
    const value = values[key];
    if (isChoice(key, value)) next[key] = value;
  }
  const rate = finiteNumber(values.ttsRate);
  if (rate !== undefined && rate >= 0.5 && rate <= 2) {
    next.ttsRate = Math.round(rate * 100) / 100;
  }
  const voice = boundedVoice(values.ttsVoice);
  if (voice !== undefined) next.ttsVoice = voice;
  return next;
}

function savedValues(parsed) {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
  if (parsed.version === VERSION || parsed.version === 1) return narrow(parsed.values);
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

function globalDocument(options) {
  return options.document ?? globalThis.document;
}

function capabilityEnabled(options, key) {
  const capabilities = options.capabilities;
  if (capabilities === null || typeof capabilities !== "object") return true;
  if (key === "tts" && capabilities.deviceTts === false) return false;
  return capabilities[key] !== false;
}

function notificationApi(options) {
  const value = options.notification ?? globalThis.Notification;
  if (!value || typeof value.requestPermission !== "function") return undefined;
  return value;
}

function speechApi(options) {
  const value = options.speechSynthesis ?? globalThis.speechSynthesis;
  if (!value || typeof value.speak !== "function" || typeof value.cancel !== "function")
    return undefined;
  return value;
}

function utteranceConstructor(options) {
  const value = options.speechSynthesisUtterance ?? globalThis.SpeechSynthesisUtterance;
  return typeof value === "function" ? value : undefined;
}

function permissionValue(value) {
  return value === "granted" || value === "denied" || value === "default" ? value : "unavailable";
}

function voiceId(voice) {
  const uri = typeof voice.voiceURI === "string" ? voice.voiceURI : "";
  const fallback = `${typeof voice.name === "string" ? voice.name : "voice"}|${typeof voice.lang === "string" ? voice.lang : ""}`;
  return (uri || fallback).slice(0, MAX_VOICE_VALUE_LENGTH);
}

function voicesFor(speech) {
  if (!speech || typeof speech.getVoices !== "function") return [];
  try {
    return speech
      .getVoices()
      .filter((voice) => voice && typeof voice === "object")
      .slice(0, 32)
      .map((voice) => ({
        id: voiceId(voice),
        name: typeof voice.name === "string" ? voice.name.slice(0, 96) : "System voice",
        lang: typeof voice.lang === "string" ? voice.lang.slice(0, 24) : "",
        voice,
      }));
  } catch {
    return [];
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
    target.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, values: narrow(values) }));
  } catch {
    return;
  }
}

export function applyPreferences(values, options = {}) {
  const preferences = narrow(values);
  const root = options.root ?? globalDocument(options)?.documentElement;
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
  return value
    .replace(/([a-z])([A-Z])/gu, "$1 $2")
    .replaceAll("-", " ")
    .replace(/\b\w/gu, (letter) => letter.toUpperCase());
}

function sectionKey(value) {
  return preferenceSections.some(({ key }) => key === value) ? value : "display";
}

function nextMode(mode) {
  if (mode === "default") return "on";
  if (mode === "on") return "off";
  return "default";
}

function modeLabel(mode) {
  return mode === "on" ? "On" : mode === "off" ? "Off" : "System";
}

function customEvent(documentValue, name, detail) {
  const EventConstructor =
    documentValue?.defaultView?.CustomEvent ??
    (typeof globalThis.CustomEvent === "function" ? globalThis.CustomEvent : undefined);
  return typeof EventConstructor === "function"
    ? new EventConstructor(name, { detail })
    : undefined;
}

export function mountPreferences(options = {}) {
  const config = options && typeof options === "object" ? options : {};
  const documentValue = globalDocument(config);
  if (!documentValue) throw new Error("preferences require a document");
  const storage = config.storage;
  const eventTarget = config.eventTarget ?? globalThis.window;
  let returnFocus = config.returnFocus ?? documentValue.activeElement;
  let values = applyPreferences(getPreferences(storage), config);
  let queued = false;
  let voices = voicesFor(speechApi(config));
  let permission = permissionValue(notificationApi(config)?.permission);
  let status;
  let speaking = false;

  const sheet = documentValue.createElement("section");
  sheet.className = "sypi-preferences";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-labelledby", "sypi-preferences-title");
  sheet.hidden = true;

  const heading = documentValue.createElement("h2");
  heading.id = "sypi-preferences-title";
  heading.textContent = "Preferences";
  sheet.append(heading);

  const navigation = documentValue.createElement("nav");
  navigation.className = "sypi-preferences-nav";
  navigation.setAttribute("aria-label", "Preference sections");
  navigation.setAttribute("role", "tablist");
  const sectionButtons = new Map();
  let activeSection = "display";
  for (const { key, label } of preferenceSections) {
    const button = documentValue.createElement("button");
    button.type = "button";
    button.className = "sypi-preferences-nav-button";
    button.id = `sypi-preferences-tab-${key}`;
    button.textContent = label;
    button.dataset.section = key;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", `sypi-preferences-panel-${key}`);
    button.addEventListener("click", () => selectSection(key, true));
    navigation.append(button);
    sectionButtons.set(key, button);
  }
  sheet.append(navigation);

  const controls = new Map();

  const panels = documentValue.createElement("div");
  panels.className = "sypi-preferences-panels";
  const displayFields = documentValue.createElement("div");
  displayFields.className = "sypi-preferences-display-fields";

  function group(title, key) {
    const section = documentValue.createElement("section");
    section.className = "sypi-preferences-group sypi-preferences-panel";
    section.id = `sypi-preferences-panel-${key}`;
    section.dataset.section = key;
    section.setAttribute("role", "tabpanel");
    section.setAttribute("aria-labelledby", `sypi-preferences-tab-${key}`);
    const headingNode = documentValue.createElement("h3");
    headingNode.textContent = title;
    section.append(headingNode);
    return section;
  }

  const displayGroup = group("Display", "display");
  displayGroup.append(displayFields);
  for (const key of displayKeys) {
    const label = documentValue.createElement("label");
    label.className = "sypi-preferences-field";
    const labelText = documentValue.createElement("span");
    labelText.textContent = optionLabel(key);
    const select = documentValue.createElement("select");
    select.name = key;
    select.setAttribute("aria-label", optionLabel(key));
    for (const value of choices[key]) {
      const option = documentValue.createElement("option");
      option.value = value;
      option.textContent = optionLabel(value);
      select.append(option);
    }
    select.value = values[key];
    select.addEventListener("change", () => update({ [key]: select.value }));
    label.append(labelText, select);
    displayFields.append(label);
    controls.set(key, select);
  }

  const sidePanels = documentValue.createElement("div");
  sidePanels.className = "sypi-preferences-side-panels";

  const notificationGroup = group("Notifications", "notifications");
  const notificationDescription = documentValue.createElement("p");
  notificationDescription.className = "sypi-preferences-description";
  notificationDescription.textContent = "Completed turns · all agents on this paired device";
  notificationGroup.append(notificationDescription);
  const notificationRow = documentValue.createElement("div");
  notificationRow.className = "sypi-preferences-row";
  const notificationLabel = documentValue.createElement("span");
  notificationLabel.className = "sypi-preferences-row-copy";
  notificationLabel.textContent = "Completed-turn notifications";
  const notificationToggle = documentValue.createElement("button");
  notificationToggle.type = "button";
  notificationToggle.className = "sypi-preferences-toggle";
  notificationToggle.setAttribute("role", "switch");
  notificationToggle.addEventListener("click", () =>
    update({ notifications: nextMode(values.notifications) }),
  );
  notificationRow.append(notificationLabel, notificationToggle);
  notificationGroup.append(notificationRow);
  const notificationStatus = documentValue.createElement("p");
  notificationStatus.className = "sypi-preferences-status";
  notificationStatus.setAttribute("role", "status");
  notificationGroup.append(notificationStatus);
  const notificationRequest = documentValue.createElement("button");
  notificationRequest.type = "button";
  notificationRequest.className = "secondary sypi-preferences-action";
  notificationRequest.addEventListener("click", () => void requestNotifications());
  notificationGroup.append(notificationRequest);
  sidePanels.append(notificationGroup);

  const ttsGroup = group("Read aloud", "read-aloud");
  const ttsDescription = documentValue.createElement("p");
  ttsDescription.className = "sypi-preferences-description";
  ttsDescription.textContent = "Speech stays on this device. Preview is always explicit.";
  ttsGroup.append(ttsDescription);
  const ttsRow = documentValue.createElement("div");
  ttsRow.className = "sypi-preferences-row";
  const ttsLabel = documentValue.createElement("span");
  ttsLabel.className = "sypi-preferences-row-copy";
  ttsLabel.textContent = "Device voice";
  const ttsToggle = documentValue.createElement("button");
  ttsToggle.type = "button";
  ttsToggle.className = "sypi-preferences-toggle";
  ttsToggle.setAttribute("role", "switch");
  ttsToggle.addEventListener("click", () => update({ tts: nextMode(values.tts) }));
  ttsRow.append(ttsLabel, ttsToggle);
  ttsGroup.append(ttsRow);
  const ttsStatus = documentValue.createElement("p");
  ttsStatus.className = "sypi-preferences-status";
  ttsStatus.setAttribute("role", "status");
  ttsGroup.append(ttsStatus);
  const ttsFields = documentValue.createElement("div");
  ttsFields.className = "sypi-preferences-voice-fields";
  const voiceLabel = documentValue.createElement("label");
  voiceLabel.className = "sypi-preferences-field";
  const voiceLabelText = documentValue.createElement("span");
  voiceLabelText.textContent = "Voice";
  const voiceSelect = documentValue.createElement("select");
  voiceSelect.setAttribute("aria-label", "Voice");
  voiceSelect.addEventListener("change", () => update({ ttsVoice: voiceSelect.value }));
  voiceLabel.append(voiceLabelText, voiceSelect);
  const rateLabel = documentValue.createElement("label");
  rateLabel.className = "sypi-preferences-field";
  const rateLabelText = documentValue.createElement("span");
  rateLabelText.textContent = "Speed";
  const rateSelect = documentValue.createElement("select");
  rateSelect.setAttribute("aria-label", "Speech speed");
  for (const rate of rateChoices) {
    const option = documentValue.createElement("option");
    option.value = String(rate);
    option.textContent = `${rate}×`;
    rateSelect.append(option);
  }
  rateSelect.addEventListener("change", () => update({ ttsRate: Number(rateSelect.value) }));
  rateLabel.append(rateLabelText, rateSelect);
  ttsFields.append(voiceLabel, rateLabel);
  ttsGroup.append(ttsFields);
  const ttsActions = documentValue.createElement("div");
  ttsActions.className = "sypi-preferences-actions";
  const preview = documentValue.createElement("button");
  preview.type = "button";
  preview.className = "primary sypi-preferences-action";
  preview.textContent = "Preview voice";
  preview.addEventListener("click", () => previewSpeech());
  const stop = documentValue.createElement("button");
  stop.type = "button";
  stop.className = "secondary sypi-preferences-action";
  stop.textContent = "Stop";
  stop.addEventListener("click", () => stopSpeech());
  ttsActions.append(preview, stop);
  ttsGroup.append(ttsActions);
  sidePanels.append(ttsGroup);

  panels.append(displayGroup, sidePanels);
  sheet.append(panels);
  const sectionPanels = new Map([
    ["display", displayGroup],
    ["notifications", notificationGroup],
    ["read-aloud", ttsGroup],
  ]);

  const statusNode = documentValue.createElement("p");
  statusNode.className = "sypi-preferences-status sypi-preferences-status-global";
  statusNode.setAttribute("role", "status");
  statusNode.setAttribute("aria-live", "polite");
  sheet.append(statusNode);

  const actions = documentValue.createElement("div");
  actions.className = "sypi-preferences-actions sypi-preferences-footer";
  const reset = documentValue.createElement("button");
  reset.type = "button";
  reset.className = "secondary sypi-preferences-action";
  reset.textContent = "Reset preferences";
  reset.addEventListener("click", () => update(defaults));
  const close = documentValue.createElement("button");
  close.type = "button";
  close.className = "primary sypi-preferences-action";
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
  documentValue.body.append(sheet);

  function notificationAvailable() {
    return capabilityEnabled(config, "notifications") && notificationApi(config) !== undefined;
  }

  function ttsAvailable() {
    return (
      capabilityEnabled(config, "tts") &&
      speechApi(config) !== undefined &&
      utteranceConstructor(config) !== undefined
    );
  }

  function mutedOrPrivate() {
    const root = documentValue.documentElement;
    let callbackMuted = false;
    if (typeof config.isMuted === "function") {
      try {
        callbackMuted = config.isMuted() === true;
      } catch {
        callbackMuted = true;
      }
    }
    return (
      callbackMuted ||
      config.muted === true ||
      config.privacyMode === true ||
      root?.dataset.muted === "true" ||
      root?.dataset.privacyMode === "true"
    );
  }

  function selectSection(next, focus = false) {
    activeSection = sectionKey(next);
    for (const { key } of preferenceSections) {
      const button = sectionButtons.get(key);
      const panel = sectionPanels.get(key);
      const active = key === activeSection;
      button?.setAttribute("aria-selected", String(active));
      if (button) button.tabIndex = active ? 0 : -1;
      if (panel) panel.dataset.active = String(active);
    }
    if (focus) sectionButtons.get(activeSection)?.focus();
    return activeSection;
  }

  function setStatus(message, kind = "info") {
    const visibleMessage = preferenceStatusCopy(message, kind);
    status = { message: visibleMessage, kind };
    statusNode.textContent = visibleMessage;
    statusNode.dataset.kind = kind;
    const callback = config.onStatus;
    if (typeof callback === "function")
      callback({ message: visibleMessage, kind, controller: api });
    const event = customEvent(documentValue, "sypi-preferences-status", {
      message: visibleMessage,
      kind,
      controller: api,
    });
    if (event && typeof eventTarget?.dispatchEvent === "function") eventTarget.dispatchEvent(event);
    return status;
  }

  function dispatch() {
    queued = false;
    const event = customEvent(documentValue, "sypi-preferences-change", { ...values });
    if (event && typeof eventTarget?.dispatchEvent === "function") eventTarget.dispatchEvent(event);
  }

  function update(patch) {
    const nextPatch = patch && typeof patch === "object" ? patch : {};
    values = applyPreferences({ ...values, ...nextPatch }, config);
    savePreferences(values, storage);
    for (const [key, control] of controls) control.value = values[key];
    if (!queued) {
      queued = true;
      queueMicrotask(dispatch);
    }
    render();
    return { ...values };
  }

  function refreshNotificationPermission() {
    permission = permissionValue(notificationApi(config)?.permission);
    render();
    return permission;
  }

  async function requestNotifications() {
    if (!notificationAvailable()) {
      setStatus("preferences: notifications are unavailable in this browser", "warning");
      return { ok: false, reason: "unavailable" };
    }
    const notification = notificationApi(config);
    if (permission === "granted") {
      setStatus("preferences: notifications are already enabled");
      return { ok: true, permission };
    }
    if (permission === "denied") {
      setStatus("preferences: notifications are blocked in browser settings", "warning");
      return { ok: false, reason: "denied", permission };
    }
    try {
      const result = await notification.requestPermission();
      permission = permissionValue(result);
      if (permission === "granted") {
        update({ notifications: "on" });
        setStatus("preferences: notifications enabled");
        return { ok: true, permission };
      }
      if (permission === "denied") {
        setStatus("preferences: notifications were blocked", "warning");
        return { ok: false, reason: "denied", permission };
      }
      setStatus("preferences: notification permission was not granted", "warning");
      return { ok: false, reason: "default", permission };
    } catch {
      setStatus("preferences: notification permission failed", "error");
      return { ok: false, reason: "request" };
    }
  }

  function refreshVoices() {
    voices = voicesFor(speechApi(config));
    render();
    return voices.map(({ id, name, lang }) => ({ id, name, lang }));
  }

  function previewSpeech() {
    if (!ttsAvailable()) {
      setStatus("preferences: device speech is unavailable in this browser", "warning");
      return { ok: false, reason: "unavailable" };
    }
    if (values.tts === "off") {
      setStatus("preferences: read aloud is turned off", "warning");
      return { ok: false, reason: "disabled" };
    }
    if (mutedOrPrivate()) {
      setStatus("preferences: voice preview is muted for privacy", "warning");
      return { ok: false, reason: "muted" };
    }
    const speech = speechApi(config);
    const Utterance = utteranceConstructor(config);
    const previewText = String(config.previewText ?? "This is a SyPi voice preview.").slice(
      0,
      MAX_PREVIEW_TEXT_LENGTH,
    );
    try {
      const utterance = new Utterance(previewText);
      utterance.rate = values.ttsRate;
      const selected = voices.find((voice) => voice.id === values.ttsVoice);
      if (selected) utterance.voice = selected.voice;
      speech.cancel();
      speech.speak(utterance);
      speaking = true;
      render();
      setStatus("preferences: reading the voice preview");
      return { ok: true, voice: values.ttsVoice, rate: values.ttsRate };
    } catch {
      setStatus("preferences: voice preview failed", "error");
      return { ok: false, reason: "speech" };
    }
  }

  function stopSpeech(stopOptions = {}) {
    const speech = speechApi(config);
    if (!speech) {
      if (!stopOptions.silent)
        setStatus("preferences: device speech is unavailable in this browser", "warning");
      return { ok: false, reason: "unavailable" };
    }
    try {
      speech.cancel();
      speaking = false;
      render();
      if (!stopOptions.silent) setStatus("preferences: stopped reading");
      return { ok: true };
    } catch {
      if (!stopOptions.silent) setStatus("preferences: speech could not stop", "error");
      return { ok: false, reason: "speech" };
    }
  }

  function renderVoiceOptions() {
    voiceSelect.replaceChildren();
    const system = documentValue.createElement("option");
    system.value = "";
    system.textContent = "System voice";
    voiceSelect.append(system);
    for (const voice of voices) {
      const option = documentValue.createElement("option");
      option.value = voice.id;
      option.textContent = voice.lang ? `${voice.name} · ${voice.lang}` : voice.name;
      voiceSelect.append(option);
    }
    voiceSelect.value = voices.some((voice) => voice.id === values.ttsVoice) ? values.ttsVoice : "";
    rateSelect.value = String(values.ttsRate);
  }

  function render() {
    selectSection(activeSection);
    for (const [key, control] of controls) control.value = values[key];
    renderVoiceOptions();
    const notificationsReady = notificationAvailable();
    const notificationMode = modeLabel(values.notifications);
    notificationToggle.textContent = notificationMode;
    notificationToggle.setAttribute(
      "aria-label",
      `Completed-turn notifications: ${notificationMode}`,
    );
    notificationToggle.setAttribute("aria-checked", String(values.notifications === "on"));
    notificationToggle.disabled = !notificationsReady;
    notificationRequest.disabled =
      !notificationsReady || permission === "granted" || permission === "denied";
    notificationRequest.textContent =
      permission === "granted" ? "Notifications enabled" : "Enable notifications";
    notificationStatus.textContent = !notificationsReady
      ? preferenceStatusCopy(
          "preferences: notifications are unavailable in this browser or host",
          "warning",
        )
      : permission === "granted"
        ? preferenceStatusCopy("preferences: permission granted")
        : permission === "denied"
          ? preferenceStatusCopy("preferences: blocked in browser settings", "warning")
          : preferenceStatusCopy(
              "preferences: permission needed before push can arrive",
              "warning",
            );
    const speechReady = ttsAvailable();
    const ttsMode = modeLabel(values.tts);
    ttsToggle.textContent = ttsMode;
    ttsToggle.setAttribute("aria-label", `Device voice: ${ttsMode}`);
    ttsToggle.setAttribute("aria-checked", String(values.tts === "on"));
    ttsToggle.disabled = !speechReady;
    voiceSelect.disabled = !speechReady;
    rateSelect.disabled = !speechReady;
    const muted = mutedOrPrivate();
    preview.disabled = !speechReady || values.tts === "off" || muted;
    stop.disabled = !speechReady || !speaking;
    ttsStatus.textContent = !speechReady
      ? preferenceStatusCopy("preferences: device speech is unavailable in this browser", "warning")
      : muted
        ? preferenceStatusCopy("preferences: voice preview is muted for privacy", "warning")
        : preferenceStatusCopy("preferences: preview only; nothing speaks automatically");
    if (status) {
      statusNode.textContent = status.message;
      statusNode.dataset.kind = status.kind;
    }
  }

  const speech = speechApi(config);
  const voicesChanged = () => refreshVoices();
  if (speech && typeof speech.addEventListener === "function")
    speech.addEventListener("voiceschanged", voicesChanged);
  render();

  function show(initialSection = activeSection) {
    returnFocus = config.returnFocus ?? documentValue.activeElement;
    sheet.hidden = false;
    selectSection(initialSection);
    refreshNotificationPermission();
    refreshVoices();
    sectionButtons.get(activeSection)?.focus();
  }

  function hide() {
    sheet.hidden = true;
    stopSpeech({ silent: true });
    if (typeof returnFocus?.focus === "function") returnFocus.focus();
  }

  const api = Object.freeze({
    element: sheet,
    get: () => ({ ...values }),
    getCapabilities: () => ({
      notifications: notificationAvailable(),
      tts: ttsAvailable(),
      permission,
    }),
    getVoices: () => voices.map(({ id, name, lang }) => ({ id, name, lang })),
    getSection: () => activeSection,
    update,
    show,
    hide,
    requestNotifications,
    previewSpeech,
    stopSpeech,
    refreshVoices,
    refreshNotificationPermission,
    destroy() {
      stopSpeech({ silent: true });
      if (speech && typeof speech.removeEventListener === "function")
        speech.removeEventListener("voiceschanged", voicesChanged);
      if (sheet.parentNode && typeof sheet.parentNode.removeChild === "function")
        sheet.parentNode.removeChild(sheet);
    },
  });
  return api;
}
