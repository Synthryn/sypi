import { actionStatusCopy } from "./error-copy.js";

const BUILTIN_ACTIONS = [
  {
    id: "command-palette",
    label: "Commands",
    description: "Search actions",
    shortcut: "Mod-K",
  },
  {
    id: "copy-last",
    label: "Copy last",
    description: "Copy the latest assistant reply",
  },
  {
    id: "paste",
    label: "Paste",
    description: "Paste from the clipboard",
  },
  {
    id: "photos",
    label: "Photos",
    description: "Choose photos",
  },
  {
    id: "camera",
    label: "Camera",
    description: "Take a photo",
  },
  {
    id: "files",
    label: "Files",
    description: "Attach files",
  },
  {
    id: "dictate",
    label: "Voice",
    description: "Dictate a message",
  },
  {
    id: "speak-last",
    label: "Listen",
    description: "Read the latest assistant reply aloud",
  },
  {
    id: "stop-speaking",
    label: "Stop",
    description: "Stop reading aloud",
  },
  {
    id: "agent-previous",
    label: "Previous agent",
    description: "Switch to the previous agent",
    shortcut: "Shift-Tab",
  },
  {
    id: "agent-next",
    label: "Next agent",
    description: "Switch to the next agent",
    shortcut: "Tab",
  },
  {
    id: "reconnect",
    label: "Reconnect",
    description: "Retry the private host connection",
  },
];

const QUICK_ACTIONS = [
  "command-palette",
  "copy-last",
  "paste",
  "photos",
  "camera",
  "files",
  "dictate",
  "agent-previous",
  "agent-next",
  "reconnect",
];

const TERMINAL_KEYS = [
  { id: "left", label: "←", name: "Left arrow", text: "\u001b[D" },
  { id: "up", label: "↑", name: "Up arrow", text: "\u001b[A" },
  { id: "down", label: "↓", name: "Down arrow", text: "\u001b[B" },
  { id: "right", label: "→", name: "Right arrow", text: "\u001b[C" },
  { id: "escape", label: "Esc", name: "Escape", text: "\u001b" },
  { id: "enter", label: "Enter", name: "Enter", text: "\r" },
  { id: "interrupt", label: "Ctrl-C", name: "Control C", text: "\u0003" },
];

const BUILTIN_IDS = new Set(BUILTIN_ACTIONS.map((action) => action.id));

function unsupportedReason(id) {
  if (id === "copy-last" || id === "paste") return "clipboard access is unavailable";
  if (id === "photos" || id === "camera" || id === "files") return "file access is unavailable";
  if (id === "dictate") return "voice input is unavailable in this browser";
  if (id === "speak-last" || id === "stop-speaking") return "speech playback is unavailable";
  if (id === "agent-previous" || id === "agent-next") return "agent switching is unavailable";
  return "action is unavailable";
}

function canReadClipboard(value) {
  return Boolean(
    value && (typeof value.readText === "function" || typeof value.read === "function"),
  );
}

function canWriteClipboard(value) {
  return Boolean(value && typeof value.writeText === "function");
}

function hasValue(value) {
  return value !== undefined && value !== null;
}

function asText(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (typeof value.text === "string") return value.text;
  if (typeof value.content === "string") return value.content;
  if (Array.isArray(value.content)) {
    return value.content
      .filter((part) => part && typeof part === "object" && part.type === "text")
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("\n");
  }
  return "";
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function filesFrom(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value.length === "number") return Array.from(value);
  if (typeof value[Symbol.iterator] === "function") return [...value];
  return [];
}

function dispatch(target, name, detail) {
  if (!target || typeof target.dispatchEvent !== "function") return false;
  const EventConstructor = globalThis.CustomEvent;
  if (typeof EventConstructor !== "function") return false;
  target.dispatchEvent(new EventConstructor(`sypi:${name}`, { bubbles: true, detail }));
  return true;
}

function listen(target, name, handler) {
  if (typeof target?.addEventListener === "function") {
    target.addEventListener(name, handler);
    return;
  }
  if (target && typeof target === "object") target[`on${name}`] = handler;
}

function terminalTextForKeyboardEvent(event) {
  if (!event || event.isComposing || event.metaKey) return undefined;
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
  if (event.ctrlKey && typeof event.key === "string" && event.key.length === 1) {
    const code = event.key.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
  }
  if (event.altKey && typeof event.key === "string" && event.key.length === 1)
    return `\u001b${event.key}`;
  if (!event.ctrlKey && !event.altKey && typeof event.key === "string" && event.key.length === 1)
    return event.key;
  return undefined;
}

function terminalTextForKey(key) {
  const entry = TERMINAL_KEYS.find((item) => item.id === key || item.label === key);
  return entry?.text;
}

function defaultDocument() {
  return typeof globalThis.document === "object" ? globalThis.document : undefined;
}

function defaultNavigator() {
  return typeof globalThis.navigator === "object" ? globalThis.navigator : undefined;
}

function findTextTarget(root, configured) {
  if (typeof configured === "function") return configured();
  if (configured && typeof configured === "object") return configured;
  if (typeof configured === "string" && root?.querySelector) return root.querySelector(configured);
  if (root?.querySelector)
    return root.querySelector("[data-sypi-composer], textarea, [contenteditable='true']");
  return undefined;
}

function insertText(target, text, documentValue) {
  if (!target) return false;
  if (typeof target.setRangeText === "function") {
    const start = Number.isInteger(target.selectionStart)
      ? target.selectionStart
      : target.value.length;
    const end = Number.isInteger(target.selectionEnd) ? target.selectionEnd : start;
    target.setRangeText(text, start, end, "end");
  } else if (target.isContentEditable) {
    target.textContent = `${target.textContent ?? ""}${text}`;
  } else if (typeof target.value === "string") {
    target.value = `${target.value}${text}`;
  } else {
    return false;
  }
  if (typeof target.focus === "function") target.focus();
  const EventConstructor = documentValue?.defaultView?.Event ?? globalThis.Event;
  if (typeof target.dispatchEvent === "function" && typeof EventConstructor === "function")
    target.dispatchEvent(new EventConstructor("input", { bubbles: true }));
  return true;
}

function normalizeAction(value, existing) {
  if (!value || typeof value !== "object" || typeof value.id !== "string") return undefined;
  if (!BUILTIN_IDS.has(value.id) && typeof value.run !== "function") return undefined;
  return {
    ...existing,
    ...value,
    label: typeof value.label === "string" ? value.label : (existing?.label ?? value.id),
    description:
      typeof value.description === "string" ? value.description : (existing?.description ?? ""),
  };
}

function suppliedActions(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object")
    return Object.entries(value).map(([id, action]) => ({ ...action, id }));
  return [];
}

function callback(config, ...names) {
  for (const name of names) {
    if (typeof config[name] === "function") return config[name];
  }
  return undefined;
}

function createActionController(options = {}) {
  const config = { ...options };
  const documentValue = config.document ?? defaultDocument();
  const navigatorValue = config.navigator ?? defaultNavigator();
  const actions = new Map(BUILTIN_ACTIONS.map((action) => [action.id, { ...action }]));
  const state = {
    online: config.online !== undefined ? Boolean(config.online) : navigatorValue?.onLine !== false,
    paletteOpen: false,
    paletteQuery: "",
    paletteIndex: 0,
    dictating: false,
    recognition: undefined,
    messages: Array.isArray(config.messages) ? [...config.messages] : [],
    agents: Array.isArray(config.agents) ? [...config.agents] : [],
    agentIndex: 0,
    status: undefined,
    attachments: [],
  };
  let root;
  let rail;
  let statusNode;
  let connectionNode;
  let reconnectButton;
  let palette;
  let paletteInput;
  let paletteList;
  let photoInput;
  let cameraInput;
  let fileInput;
  let previousFocus;
  let eventTarget;
  let onlineListener;
  let offlineListener;

  function getClipboard() {
    const value = config.clipboard ?? navigatorValue?.clipboard;
    return value && typeof value === "object" ? value : undefined;
  }

  function latestMessage() {
    const getter = callback(config, "getLastAssistantMessage", "getLastMessage");
    if (getter) return getter();
    if (hasValue(config.lastAssistantMessage)) return config.lastAssistantMessage;
    for (let index = state.messages.length - 1; index >= 0; index -= 1) {
      if (state.messages[index]?.role === "assistant") return state.messages[index];
    }
    return undefined;
  }

  function setStatus(message, kind = "info") {
    state.status = { message: actionStatusCopy(message, kind), kind };
    const onStatus = callback(config, "onStatus", "status");
    if (onStatus) onStatus(state.status);
    dispatch(root, "status", state.status);
    renderStatus();
    return state.status;
  }

  function speechSynthesis() {
    const value = config.speechSynthesis ?? globalThis.speechSynthesis;
    return value && typeof value.speak === "function" && typeof value.cancel === "function"
      ? value
      : undefined;
  }

  function recognitionConstructor() {
    return (
      config.speechRecognition ??
      config.speechRecognitionFactory ??
      globalThis.SpeechRecognition ??
      globalThis.webkitSpeechRecognition
    );
  }

  function actionAvailable(action) {
    if (action.available === false) return false;
    if (typeof action.available === "function" && !action.available({ controller: api, state }))
      return false;
    if (action.id === "command-palette") return Boolean(palette);
    if (action.id === "copy-last")
      return Boolean(
        callback(config, "onCopyLast", "copyLast") ||
        (latestMessage() && canWriteClipboard(getClipboard())),
      );
    if (action.id === "paste")
      return Boolean(callback(config, "onPaste", "paste") || canReadClipboard(getClipboard()));
    if (action.id === "photos" || action.id === "camera" || action.id === "files")
      return Boolean(root);
    if (action.id === "dictate")
      return Boolean(
        callback(config, "onDictationStart", "dictationStart") || recognitionConstructor(),
      );
    if (action.id === "speak-last")
      return Boolean(
        callback(config, "onSpeak", "speak") || (latestMessage() && speechSynthesis()),
      );
    if (action.id === "stop-speaking")
      return Boolean(speechSynthesis() || callback(config, "onStopSpeaking"));
    if (action.id === "agent-previous" || action.id === "agent-next")
      return state.agents.length > 1 || Boolean(callback(config, "onAgentChange", "agentChange"));
    if (action.id === "reconnect")
      return Boolean(callback(config, "onReconnect", "reconnect") || root);
    return true;
  }

  function actionList() {
    return [...actions.values()];
  }

  function filteredActions() {
    const query = state.paletteQuery.trim().toLocaleLowerCase();
    return actionList().filter((action) => {
      if (!query) return true;
      return `${action.label} ${action.description} ${action.id}`
        .toLocaleLowerCase()
        .includes(query);
    });
  }

  function makeButton(action, unavailable) {
    const button = documentValue.createElement("button");
    button.type = "button";
    button.className = "sypi-action";
    button.dataset.sypiAction = action.id;
    button.textContent = action.label;
    button.setAttribute("aria-label", action.label);
    if (action.shortcut) button.title = `${action.description} (${action.shortcut})`;
    else if (action.description) button.title = action.description;
    if (unavailable) {
      button.disabled = true;
      button.title = `${action.description || action.label}: ${unsupportedReason(action.id)}`;
    }
    return button;
  }

  function renderRail() {
    if (!rail) return;
    rail.replaceChildren();
    rail.setAttribute("aria-label", "Quick actions");
    const configured = Array.isArray(config.quickActions) ? config.quickActions : QUICK_ACTIONS;
    for (const id of configured) {
      const action = actions.get(typeof id === "string" ? id : id?.id);
      if (!action) continue;
      rail.append(makeButton(action, !actionAvailable(action)));
    }
    const keyRail = documentValue.createElement("div");
    keyRail.className = "sypi-key-rail";
    keyRail.setAttribute("aria-label", "Keyboard helpers");
    for (const key of TERMINAL_KEYS.slice(0, 4)) {
      const button = documentValue.createElement("button");
      button.type = "button";
      button.className = "sypi-key";
      button.dataset.sypiKey = key.id;
      button.textContent = key.label;
      button.setAttribute("aria-label", key.name);
      button.title = key.name;
      keyRail.append(button);
    }
    rail.append(keyRail);
  }

  function renderStatus() {
    if (!statusNode) return;
    statusNode.dataset.state = state.online ? "online" : "offline";
    connectionNode.textContent = state.online ? "online" : "offline; reconnect when available";
    reconnectButton.hidden = state.online;
    const message = statusNode.querySelector("[data-sypi-status-message]");
    if (message) {
      message.textContent = state.status?.message ?? "";
      message.dataset.kind = state.status?.kind ?? "info";
    }
  }

  function renderPalette() {
    if (!paletteList) return;
    paletteList.replaceChildren();
    const available = filteredActions();
    if (available.length === 0) {
      const empty = documentValue.createElement("p");
      empty.className = "sypi-command-empty";
      empty.textContent = "No actions match";
      paletteList.append(empty);
      paletteInput?.removeAttribute("aria-activedescendant");
      return;
    }
    state.paletteIndex = Math.min(state.paletteIndex, available.length - 1);
    available.forEach((action, index) => {
      const unavailable = !actionAvailable(action);
      const button = makeButton(action, unavailable);
      button.classList.add("sypi-command-item");
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(index === state.paletteIndex));
      button.id = `sypi-command-option-${index}`;
      button.dataset.sypiPaletteIndex = String(index);
      const description = documentValue.createElement("span");
      description.className = "sypi-command-description";
      description.textContent = unavailable ? unsupportedReason(action.id) : action.description;
      button.append(description);
      paletteList.append(button);
    });
    paletteInput?.setAttribute(
      "aria-activedescendant",
      `sypi-command-option-${state.paletteIndex}`,
    );
  }

  function trapPaletteFocus(event) {
    if (!palette || event.key !== "Tab") return false;
    const focusable = [
      ...palette.querySelectorAll(
        'button:not([disabled]), input, a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((candidate) => candidate.getClientRects().length > 0);
    if (focusable.length === 0) return false;
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && documentValue.activeElement === first) {
      event.preventDefault();
      last.focus();
      return true;
    }
    if (!event.shiftKey && documentValue.activeElement === last) {
      event.preventDefault();
      first.focus();
      return true;
    }
    return false;
  }

  function render() {
    renderRail();
    renderStatus();
    if (state.paletteOpen) renderPalette();
  }

  function addFileInput(kind, accept, capture) {
    const input = documentValue.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = kind !== "camera";
    if (capture) input.setAttribute("capture", capture);
    input.hidden = true;
    input.dataset.sypiFileKind = kind;
    input.addEventListener("change", () => void deliverFiles(kind, input.files));
    root.append(input);
    return input;
  }

  async function deliverFiles(kind, value) {
    const files = filesFrom(value);
    if (files.length === 0) {
      setStatus(`actions: no ${kind} selected`, "warning");
      return { ok: false, reason: "empty" };
    }
    state.attachments = files;
    const onFiles = callback(config, "onFiles", "onAttachments", "files");
    try {
      if (onFiles) await onFiles(files, { kind, controller: api });
      else dispatch(root, "files", { files, kind });
      setStatus(`actions: ${files.length} ${kind} ready`);
      return { ok: true, files, kind };
    } catch (error) {
      setStatus(`actions: file acquisition failed: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    } finally {
      const input = kind === "photos" ? photoInput : kind === "camera" ? cameraInput : fileInput;
      if (input) input.value = "";
    }
  }

  async function copyLast() {
    const custom = callback(config, "onCopyLast", "copyLast");
    if (custom) {
      try {
        const result = await custom({ controller: api, message: latestMessage() });
        if (result === false) {
          setStatus("actions: copy was not completed", "warning");
          return { ok: false, reason: "cancelled" };
        }
        setStatus("actions: last reply copied");
        return { ok: true, result };
      } catch (error) {
        setStatus(`actions: copy failed: ${errorText(error)}`, "error");
        return { ok: false, reason: errorText(error) };
      }
    }
    const text = asText(latestMessage());
    const clipboard = getClipboard();
    if (!text.trim()) {
      setStatus("actions: there is no assistant reply to copy yet", "warning");
      return { ok: false, reason: "empty" };
    }
    if (!canWriteClipboard(clipboard)) {
      setStatus("actions: clipboard access is unavailable", "warning");
      return { ok: false, reason: "clipboard" };
    }
    try {
      await clipboard.writeText(text);
      setStatus("actions: last reply copied");
      return { ok: true, text };
    } catch (error) {
      setStatus(`actions: clipboard write failed: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    }
  }

  async function pasteClipboardImage(clipboard) {
    if (!clipboard || typeof clipboard.read !== "function") return undefined;
    const items = await clipboard.read();
    for (const item of items) {
      const type = filesFrom(item?.types).find((value) => value.startsWith("image/"));
      if (!type || typeof item.getType !== "function") continue;
      const blob = await item.getType(type);
      const FileConstructor = config.fileConstructor ?? globalThis.File;
      const file =
        typeof FileConstructor === "function"
          ? new FileConstructor([blob], `clipboard-photo.${type.split("/")[1] ?? "bin"}`, {
              type,
            })
          : blob;
      return deliverFiles("photos", [file]);
    }
    return undefined;
  }

  async function paste() {
    const custom = callback(config, "onPaste", "paste");
    if (custom) {
      try {
        const result = await custom({
          controller: api,
          target: findTextTarget(root, config.composer),
        });
        if (result === false) {
          setStatus("actions: paste was not completed", "warning");
          return { ok: false, reason: "cancelled" };
        }
        setStatus("actions: clipboard pasted");
        return { ok: true, result };
      } catch (error) {
        setStatus(`actions: paste failed: ${errorText(error)}`, "error");
        return { ok: false, reason: errorText(error) };
      }
    }
    const clipboard = getClipboard();
    if (!canReadClipboard(clipboard)) {
      setStatus("actions: clipboard access is unavailable; use the field's paste menu", "warning");
      return { ok: false, reason: "clipboard" };
    }
    try {
      const imageResult = await pasteClipboardImage(clipboard);
      if (imageResult) return imageResult;
      if (typeof clipboard.readText !== "function") {
        setStatus("actions: clipboard has no text or image content", "warning");
        return { ok: false, reason: "empty" };
      }
      const text = await clipboard.readText();
      if (text === "") {
        setStatus("actions: clipboard is empty", "warning");
        return { ok: false, reason: "empty" };
      }
      const target = findTextTarget(root, config.composer);
      if (!insertText(target, text, documentValue)) {
        setStatus("actions: focus the message field before pasting", "warning");
        return { ok: false, reason: "target" };
      }
      setStatus("actions: clipboard pasted");
      return { ok: true, text };
    } catch (error) {
      setStatus(
        `actions: clipboard read failed; use the field's paste menu (${errorText(error)})`,
        "error",
      );
      return { ok: false, reason: errorText(error) };
    }
  }

  function fileAction(kind) {
    const input = kind === "photos" ? photoInput : kind === "camera" ? cameraInput : fileInput;
    if (!input) {
      setStatus(`actions: ${kind} are unavailable until the controller is mounted`, "warning");
      return { ok: false, reason: "unmounted" };
    }
    try {
      input.click();
      return { ok: true, kind };
    } catch (error) {
      setStatus(`actions: ${kind} could not open: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    }
  }

  function currentAgent() {
    return state.agents[state.agentIndex];
  }

  async function switchAgent(direction) {
    const onChange = callback(config, "onAgentChange", "agentChange");
    if (state.agents.length < 2 && !onChange) {
      setStatus("actions: agent switching is unavailable", "warning");
      return { ok: false, reason: "agents" };
    }
    const previous = currentAgent();
    if (state.agents.length > 1)
      state.agentIndex = (state.agentIndex + direction + state.agents.length) % state.agents.length;
    const next = currentAgent();
    try {
      if (onChange) await onChange(next, { direction, previous, controller: api });
      else dispatch(root, "agent-change", { agent: next, previous, direction });
      setStatus(
        next ? `actions: switched to ${asText(next.name ?? next)}` : "actions: agent switched",
      );
      return { ok: true, agent: next };
    } catch (error) {
      setStatus(`actions: agent switch failed: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    }
  }

  async function startDictation() {
    if (state.dictating) {
      stopDictation();
      return { ok: true, stopped: true };
    }
    const custom = callback(config, "onDictationStart", "dictationStart");
    const source = recognitionConstructor();
    if (!source && !custom) {
      setStatus("actions: voice input is unavailable in this browser", "warning");
      return { ok: false, reason: "speech-recognition" };
    }
    if (custom) {
      try {
        const result = await custom({ controller: api });
        state.dictating = true;
        setStatus("actions: listening");
        return { ok: true, result };
      } catch (error) {
        setStatus(`actions: dictation failed: ${errorText(error)}`, "error");
        return { ok: false, reason: errorText(error) };
      }
    }
    try {
      const recognition =
        config.speechRecognitionFactory && config.speechRecognition === undefined
          ? await config.speechRecognitionFactory()
          : new source();
      if (!recognition) throw new Error("speech recognition could not start");
      state.recognition = recognition;
      state.dictating = true;
      recognition.continuous = false;
      recognition.interimResults = true;
      if (config.dictationLanguage) recognition.lang = config.dictationLanguage;
      const resultListener = (event) => {
        let finalText = "";
        let interimText = "";
        const results = event.results ?? [];
        for (let index = event.resultIndex ?? 0; index < results.length; index += 1) {
          const result = results[index];
          const transcript = result?.[0]?.transcript;
          if (typeof transcript !== "string") continue;
          if (result.isFinal) finalText += transcript;
          else interimText += transcript;
        }
        if (interimText) dispatch(root, "dictation", { text: interimText, final: false });
        if (finalText) {
          insertText(findTextTarget(root, config.composer), finalText, documentValue);
          const onDictation = callback(config, "onDictation", "dictation");
          if (onDictation) onDictation(finalText, { final: true, controller: api });
          dispatch(root, "dictation", { text: finalText, final: true });
        }
      };
      const errorListener = (event) => {
        state.dictating = false;
        setStatus(`actions: dictation failed: ${event.error ?? "unknown error"}`, "error");
      };
      const endListener = () => {
        state.dictating = false;
        state.recognition = undefined;
        renderRail();
      };
      listen(recognition, "result", resultListener);
      listen(recognition, "error", errorListener);
      listen(recognition, "end", endListener);
      recognition.start();
      setStatus("actions: listening");
      renderRail();
      return { ok: true, recognition };
    } catch (error) {
      state.dictating = false;
      setStatus(`actions: dictation could not start: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    }
  }

  function stopDictation() {
    try {
      if (state.recognition && typeof state.recognition.stop === "function")
        state.recognition.stop();
      state.dictating = false;
      state.recognition = undefined;
      setStatus("actions: dictation stopped");
      renderRail();
      return { ok: true };
    } catch (error) {
      setStatus(`actions: dictation could not stop: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    }
  }

  async function speakLast() {
    const text = asText(latestMessage());
    const onSpeak = callback(config, "onSpeak", "speak");
    if (!text.trim() && !onSpeak) {
      setStatus("actions: there is no assistant reply to read yet", "warning");
      return { ok: false, reason: "empty" };
    }
    if (onSpeak) {
      try {
        const result = await onSpeak(text, { controller: api });
        if (result === false) {
          setStatus("actions: speech was not started", "warning");
          return { ok: false, reason: "cancelled" };
        }
        setStatus("actions: reading reply");
        return { ok: true, text, result };
      } catch (error) {
        setStatus(`actions: speech failed: ${errorText(error)}`, "error");
        return { ok: false, reason: errorText(error) };
      }
    }
    const speech = speechSynthesis();
    if (!speech) {
      setStatus("actions: speech playback is unavailable", "warning");
      return { ok: false, reason: "speech-synthesis" };
    }
    try {
      speech.cancel();
      const Utterance = config.speechSynthesisUtterance ?? globalThis.SpeechSynthesisUtterance;
      const utterance = typeof Utterance === "function" ? new Utterance(text) : { text };
      speech.speak(utterance);
      setStatus("actions: reading reply");
      return { ok: true, text };
    } catch (error) {
      setStatus(`actions: speech could not start: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    }
  }

  function stopSpeaking() {
    const custom = callback(config, "onStopSpeaking", "stopSpeaking");
    try {
      if (custom) custom({ controller: api });
      else speechSynthesis()?.cancel();
      setStatus("actions: stopped reading");
      return { ok: true };
    } catch (error) {
      setStatus(`actions: speech could not stop: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    }
  }

  async function reconnect() {
    const onReconnect = callback(config, "onReconnect", "reconnect");
    try {
      if (onReconnect) await onReconnect({ controller: api, online: state.online });
      else if (!dispatch(root, "reconnect", { online: state.online })) {
        setStatus("actions: reconnect hook is unavailable", "warning");
        return { ok: false, reason: "hook" };
      }
      setStatus("actions: reconnecting");
      return { ok: true };
    } catch (error) {
      setStatus(`actions: reconnect failed: ${errorText(error)}`, "error");
      return { ok: false, reason: errorText(error) };
    }
  }

  async function run(id) {
    const action = actions.get(id);
    if (!action) return { ok: false, reason: "unknown-action" };
    if (!actionAvailable(action)) {
      setStatus(`actions: ${unsupportedReason(id)}`, "warning");
      return { ok: false, reason: "unavailable" };
    }
    if (id === "command-palette") {
      api.togglePalette();
      return { ok: true };
    }
    if (state.paletteOpen) api.closePalette();
    let result;
    if (typeof action.run === "function") {
      try {
        result = await action.run({ controller: api, state, action });
      } catch (error) {
        setStatus(
          `actions: ${action.label.toLocaleLowerCase()} failed: ${errorText(error)}`,
          "error",
        );
        result = { ok: false, reason: errorText(error) };
      }
    } else if (id === "copy-last") result = await copyLast();
    else if (id === "paste") result = await paste();
    else if (id === "photos" || id === "camera" || id === "files") result = fileAction(id);
    else if (id === "dictate") result = await startDictation();
    else if (id === "speak-last") result = await speakLast();
    else if (id === "stop-speaking") result = stopSpeaking();
    else if (id === "agent-previous") result = await switchAgent(-1);
    else if (id === "agent-next") result = await switchAgent(1);
    else if (id === "reconnect") result = await reconnect();
    else result = { ok: false, reason: "unhandled-action" };
    const onAction = callback(config, "onAction", "action");
    if (onAction) await onAction(id, result, { controller: api, state });
    dispatch(root, "action", { id, result });
    render();
    return result;
  }

  function handleKey(event) {
    if (!event || event.isComposing) return false;
    const modifier = event.metaKey || event.ctrlKey;
    if (modifier && event.key.toLowerCase() === "k") {
      event.preventDefault();
      api.openPalette();
      return true;
    }
    if (state.paletteOpen && event.key === "Escape") {
      event.preventDefault();
      api.closePalette();
      return true;
    }
    if (state.paletteOpen && trapPaletteFocus(event)) return true;
    if (state.paletteOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const count = filteredActions().length;
      if (count === 0) return true;
      state.paletteIndex =
        (state.paletteIndex + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      event.preventDefault();
      renderPalette();
      return true;
    }
    if (state.paletteOpen && event.key === "Enter") {
      const selected = filteredActions()[state.paletteIndex];
      if (selected && actionAvailable(selected)) void api.run(selected.id);
      event.preventDefault();
      return true;
    }
    return false;
  }

  function openPalette() {
    if (!palette) return false;
    previousFocus = documentValue?.activeElement;
    state.paletteOpen = true;
    state.paletteQuery = "";
    state.paletteIndex = 0;
    palette.hidden = false;
    renderPalette();
    paletteInput.focus();
    return true;
  }

  function closePalette() {
    if (!palette) return false;
    state.paletteOpen = false;
    palette.hidden = true;
    if (previousFocus && typeof previousFocus.focus === "function") previousFocus.focus();
    return true;
  }

  function setOnline(value) {
    const online = Boolean(value);
    if (state.online === online) {
      renderStatus();
      return state.online;
    }
    state.online = online;
    renderStatus();
    if (state.online) setStatus("actions: connection restored");
    else setStatus("actions: offline; queued work will wait for reconnect", "warning");
    const onConnection = callback(config, "onConnection", "connection");
    if (onConnection) onConnection(state.online, { controller: api });
    dispatch(root, "connection", { online: state.online });
    return state.online;
  }

  function onRootClick(event) {
    const target = event.target;
    const button = target?.closest?.("button");
    if (!button) return;
    const id = button.dataset.sypiAction;
    if (id) {
      void api.run(id);
      return;
    }
    const key = button.dataset.sypiKey;
    if (key) {
      const text = terminalTextForKey(key);
      if (text !== undefined) {
        const onKey = callback(config, "onKey", "onTerminalKey", "terminalKey");
        if (onKey) onKey(text, { key, controller: api });
        else dispatch(root, "key", { key, text });
      }
    }
  }

  function mount(container = config.root) {
    if (!container || typeof container.append !== "function") return api;
    if (!documentValue || typeof documentValue.createElement !== "function") return api;
    if (root) api.unmount();
    root = container;
    root.classList?.add("sypi-action-controller");
    rail = documentValue.createElement("div");
    rail.className = "sypi-action-rail";
    statusNode = documentValue.createElement("div");
    statusNode.className = "sypi-actions-status";
    statusNode.setAttribute("role", "status");
    statusNode.setAttribute("aria-live", "polite");
    connectionNode = documentValue.createElement("span");
    connectionNode.className = "sypi-actions-connection";
    const message = documentValue.createElement("span");
    message.dataset.sypiStatusMessage = "true";
    reconnectButton = makeButton(actions.get("reconnect"), false);
    reconnectButton.classList.add("sypi-action-reconnect");
    statusNode.append(connectionNode, message, reconnectButton);
    palette = documentValue.createElement("section");
    palette.className = "sypi-command-palette";
    palette.hidden = true;
    palette.setAttribute("role", "dialog");
    palette.setAttribute("aria-modal", "true");
    palette.setAttribute("aria-labelledby", "sypi-command-title");
    const paletteHead = documentValue.createElement("div");
    paletteHead.className = "sypi-command-head";
    const title = documentValue.createElement("h2");
    title.id = "sypi-command-title";
    title.textContent = "Commands";
    const close = documentValue.createElement("button");
    close.type = "button";
    close.className = "sypi-action-close";
    close.dataset.sypiClosePalette = "true";
    close.textContent = "Close";
    paletteHead.append(title, close);
    paletteInput = documentValue.createElement("input");
    paletteInput.type = "search";
    paletteInput.className = "sypi-command-input";
    paletteInput.placeholder = "Search commands";
    paletteInput.setAttribute("aria-label", "Search commands");
    paletteInput.setAttribute("aria-controls", "sypi-command-list");
    paletteInput.setAttribute("aria-autocomplete", "list");
    paletteList = documentValue.createElement("div");
    paletteList.className = "sypi-command-list";
    paletteList.id = "sypi-command-list";
    paletteList.setAttribute("role", "listbox");
    palette.append(paletteHead, paletteInput, paletteList);
    photoInput = addFileInput("photos", "image/*");
    cameraInput = addFileInput("camera", "image/*", "environment");
    fileInput = addFileInput(
      "files",
      "text/plain,text/markdown,.txt,.md,.json,.js,.ts,.css,.html",
      undefined,
    );
    root.append(rail, statusNode, palette);
    root.addEventListener?.("click", onRootClick);
    paletteInput.addEventListener("input", () => {
      state.paletteQuery = paletteInput.value;
      state.paletteIndex = 0;
      renderPalette();
    });
    palette.addEventListener("click", (event) => {
      if (event.target?.closest?.("[data-sypi-close-palette]")) api.closePalette();
    });
    eventTarget = config.eventTarget ?? documentValue?.defaultView;
    if (eventTarget?.addEventListener) {
      eventTarget.addEventListener("keydown", handleKey);
      onlineListener = () => setOnline(true);
      offlineListener = () => setOnline(false);
      eventTarget.addEventListener("online", onlineListener);
      eventTarget.addEventListener("offline", offlineListener);
    }
    render();
    return api;
  }

  function unmount() {
    if (!root) return api;
    if (eventTarget?.removeEventListener) {
      eventTarget.removeEventListener("keydown", handleKey);
      if (onlineListener) eventTarget.removeEventListener("online", onlineListener);
      if (offlineListener) eventTarget.removeEventListener("offline", offlineListener);
    }
    for (const node of [rail, statusNode, palette, photoInput, cameraInput, fileInput])
      node?.remove();
    root.removeEventListener?.("click", onRootClick);
    root.classList?.remove("sypi-action-controller");
    root = undefined;
    rail = undefined;
    statusNode = undefined;
    connectionNode = undefined;
    reconnectButton = undefined;
    palette = undefined;
    paletteInput = undefined;
    paletteList = undefined;
    photoInput = undefined;
    cameraInput = undefined;
    fileInput = undefined;
    eventTarget = undefined;
    onlineListener = undefined;
    offlineListener = undefined;
    state.paletteOpen = false;
    return api;
  }

  const api = {
    mount,
    unmount,
    destroy: unmount,
    openPalette,
    closePalette,
    togglePalette: () => (state.paletteOpen ? closePalette() : openPalette()),
    run,
    invoke: run,
    handleKey,
    copyLast,
    paste,
    pickPhotos: () => fileAction("photos"),
    pickCamera: () => fileAction("camera"),
    pickFiles: () => fileAction("files"),
    startDictation,
    stopDictation,
    speakLast,
    stopSpeaking,
    reconnect,
    sendKey(keyOrEvent) {
      const text =
        typeof keyOrEvent === "string"
          ? terminalTextForKey(keyOrEvent)
          : terminalTextForKeyboardEvent(keyOrEvent);
      if (text === undefined) return undefined;
      const key = typeof keyOrEvent === "string" ? keyOrEvent : keyOrEvent.key;
      const onKey = callback(config, "onKey", "onTerminalKey", "terminalKey");
      if (onKey) onKey(text, { key, controller: api });
      else dispatch(root, "key", { key, text });
      return text;
    },
    setOnline,
    setConnected: setOnline,
    setMessages(messages) {
      state.messages = Array.isArray(messages) ? [...messages] : [];
      render();
      return api;
    },
    setLastMessage(message) {
      config.lastAssistantMessage = message;
      render();
      return api;
    },
    setAgents(agents) {
      state.agents = Array.isArray(agents) ? [...agents] : [];
      state.agentIndex = Math.min(state.agentIndex, Math.max(0, state.agents.length - 1));
      render();
      return api;
    },
    setAgentIndex(index) {
      if (state.agents.length > 0)
        state.agentIndex = Math.max(0, Math.min(index, state.agents.length - 1));
      render();
      return api;
    },
    registerAction(action) {
      const normalized = normalizeAction(action, actions.get(action?.id));
      if (!normalized) return false;
      actions.set(normalized.id, normalized);
      render();
      return true;
    },
    removeAction(id) {
      if (BUILTIN_IDS.has(id)) return false;
      const removed = actions.delete(id);
      render();
      return removed;
    },
    configure(next = {}) {
      Object.assign(config, next);
      for (const action of suppliedActions(next.actions ?? next.customActions))
        api.registerAction(action);
      render();
      return api;
    },
    state() {
      return {
        online: state.online,
        paletteOpen: state.paletteOpen,
        dictating: state.dictating,
        messages: [...state.messages],
        agents: [...state.agents],
        agentIndex: state.agentIndex,
        status: state.status,
        attachments: [...state.attachments],
      };
    },
  };

  for (const action of suppliedActions(config.actions ?? config.customActions))
    api.registerAction(action);
  return api;
}

export {
  BUILTIN_ACTIONS as DEFAULT_ACTIONS,
  QUICK_ACTIONS as DEFAULT_QUICK_ACTIONS,
  TERMINAL_KEYS,
  createActionController,
  terminalTextForKey,
  terminalTextForKeyboardEvent,
};

export default createActionController;
