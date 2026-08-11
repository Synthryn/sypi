import { uploadErrorCopy, uploadStatusCopy } from "./error-copy.js";

const DEFAULT_LIMITS = Object.freeze({
  maxCount: 4,
  maxInputBytes: 12_000_000,
  maxPayloadBytes: 1_000_000,
  maxEncodedBytes: 1_400_000,
});

const MESSAGE_ATTACHMENT_LIMITS = Object.freeze({
  maxCount: 4,
  maxNameLength: 255,
  maxMediaTypeLength: 128,
  maxEncodedBytes: 1_500_000,
});

const SUPPORTED_IMAGE_MEDIA_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);

const DEFAULT_ACCEPT = Object.freeze({
  photo: "image/*",
  camera: "image/*",
  file: ".txt,.md,.markdown,.json,.csv,.log,text/plain,text/markdown,text/csv,application/json",
});

const KIND_ALIASES = Object.freeze({
  camera: "camera",
  file: "file",
  files: "file",
  photo: "photo",
  photos: "photo",
});

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() !== "" ? value : fallback;
}

function finiteNumber(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function filesFrom(value) {
  if (value === undefined || value === null) return [];
  try {
    return Array.from(value);
  } catch {
    return [];
  }
}

function errorText(error, fallback = "attachment could not be prepared") {
  if (!(error instanceof Error) || !error.message) return fallback;
  const message = error.message.replace(/\s+/gu, " ").trim();
  const safeMessage = message.replace(
    /(?:[A-Za-z]:[\\/]|\/(?:Users|private|tmp|home|var|etc)\/)[^\s]+/gu,
    "<path>",
  );
  return safeMessage.slice(0, 240) || fallback;
}

function documentFor(options) {
  return (
    options.document ?? (typeof globalThis.document === "object" ? globalThis.document : undefined)
  );
}

function urlFor(options) {
  return options.url ?? (typeof globalThis.URL === "function" ? globalThis.URL : undefined);
}

function isFileLike(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.name === "string" &&
    typeof value.type === "string" &&
    Number.isFinite(value.size) &&
    value.size >= 0
  );
}

function attachmentName(value) {
  if (typeof value !== "string") return "";
  const separator = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  return value.slice(separator + 1);
}

function displayName(value) {
  return attachmentName(value) || "unnamed attachment";
}

function inputMediaType(value) {
  const mediaType =
    typeof value === "string" && value.length > 0 ? value : "application/octet-stream";
  return mediaType.toLocaleLowerCase() === "image/jpg" ? "image/jpeg" : mediaType;
}

function attachmentMediaType(value) {
  const mediaType = inputMediaType(value);
  const normalized = mediaType.toLocaleLowerCase();
  if (normalized === "image/jpg") return "image/jpeg";
  if (normalized.startsWith("image/") && !SUPPORTED_IMAGE_MEDIA_TYPES.has(normalized))
    throw new Error("upload: image format is unsupported; use JPEG, PNG, GIF, or WebP");
  return normalized.startsWith("image/") ? normalized : mediaType;
}

function validateAttachmentMetadata(name, mediaType) {
  if (name.length === 0 || name.length > MESSAGE_ATTACHMENT_LIMITS.maxNameLength)
    throw new Error("upload: attachment filename is invalid");
  if (mediaType.length === 0 || mediaType.length > MESSAGE_ATTACHMENT_LIMITS.maxMediaTypeLength)
    throw new Error("upload: attachment media type is invalid");
}

function validBase64(value) {
  return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value);
}

function extensionOf(name) {
  const match = /(?:^|\.)([^.]+)$/u.exec(attachmentName(name).toLocaleLowerCase());
  return match ? `.${match[1]}` : "";
}

function acceptTokens(value) {
  if (Array.isArray(value)) return value.flatMap((item) => acceptTokens(item));
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim().toLocaleLowerCase())
    .filter(Boolean);
}

export function canonicalUploadKind(value) {
  return KIND_ALIASES[String(value ?? "").toLocaleLowerCase()];
}

export function uploadAccept(kind, accepts = DEFAULT_ACCEPT) {
  const normalized = canonicalUploadKind(kind);
  if (!normalized) return "";
  const configured = accepts?.[normalized];
  return Array.isArray(configured)
    ? configured.join(",")
    : text(configured, DEFAULT_ACCEPT[normalized]);
}

export function uploadFileAccepted(file, kind, accepts = DEFAULT_ACCEPT) {
  if (!isFileLike(file)) return false;
  const normalized = canonicalUploadKind(kind);
  if (!normalized) return false;
  const tokens = acceptTokens(uploadAccept(normalized, accepts));
  if (tokens.length === 0) return true;
  const fileType = file.type.toLocaleLowerCase();
  const extension = extensionOf(file.name);
  return tokens.some(
    (token) =>
      token === fileType ||
      (token.endsWith("/*") && fileType.startsWith(token.slice(0, -1))) ||
      (token.startsWith(".") && token === extension),
  );
}

export function formatUploadBytes(value) {
  const bytes = Math.max(0, Math.round(finiteNumber(value, 0)));
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function normalizeLimits(value) {
  const source = value && typeof value === "object" ? value : {};
  return Object.freeze({
    maxCount: Math.min(
      MESSAGE_ATTACHMENT_LIMITS.maxCount,
      Math.max(1, Math.floor(finiteNumber(source.maxCount, DEFAULT_LIMITS.maxCount))),
    ),
    maxInputBytes: Math.max(
      1,
      Math.floor(finiteNumber(source.maxInputBytes, DEFAULT_LIMITS.maxInputBytes)),
    ),
    maxPayloadBytes: Math.max(
      1,
      Math.floor(finiteNumber(source.maxPayloadBytes, DEFAULT_LIMITS.maxPayloadBytes)),
    ),
    maxEncodedBytes: Math.min(
      MESSAGE_ATTACHMENT_LIMITS.maxEncodedBytes,
      Math.max(1, Math.floor(finiteNumber(source.maxEncodedBytes, DEFAULT_LIMITS.maxEncodedBytes))),
    ),
  });
}

function defaultAvailability(documentValue, value) {
  const canPick = Boolean(documentValue && typeof documentValue.createElement === "function");
  if (value === false) {
    return {
      attachments: false,
      photo: false,
      camera: false,
      file: false,
      reason: "upload: attachment picking is unavailable on this device",
    };
  }
  const source = value === true ? {} : value && typeof value === "object" ? value : {};
  const available =
    value === true || (source.attachments === undefined ? canPick : source.attachments === true);
  const reason = text(
    source.reason,
    canPick ? "" : "upload: attachment picking is unavailable in this browser",
  );
  return {
    attachments: available,
    photo: source.photo === undefined ? available : source.photo === true,
    camera: source.camera === undefined ? available : source.camera === true,
    file: source.file === undefined ? available : source.file === true,
    ...(reason ? { reason } : {}),
  };
}

function clampProgress(value) {
  return Math.max(0, Math.min(1, finiteNumber(value, 0)));
}

function dispatch(target, name, detail, documentValue) {
  if (!target || typeof target.dispatchEvent !== "function") return;
  const EventConstructor =
    documentValue?.defaultView?.CustomEvent ??
    (typeof globalThis.CustomEvent === "function" ? globalThis.CustomEvent : undefined);
  if (typeof EventConstructor === "function")
    target.dispatchEvent(new EventConstructor(`sypi:${name}`, { bubbles: true, detail }));
}

function listener(target, name, handler) {
  if (typeof target.addEventListener === "function") target.addEventListener(name, handler);
  else target[`on${name}`] = handler;
}

function dataUrlPayload(dataUrl, file, limits) {
  if (typeof dataUrl !== "string") throw new Error("upload: attachment data was not text");
  const separator = dataUrl.indexOf(",");
  const data = separator < 0 ? dataUrl : dataUrl.slice(separator + 1);
  if (data === "") throw new Error("upload: attachment is empty");
  const name = attachmentName(file.name);
  const mediaType = attachmentMediaType(file.type);
  validateAttachmentMetadata(name, mediaType);
  if (data.length > limits.maxEncodedBytes)
    throw new Error(`upload: ${displayName(name)} exceeds the encoded attachment limit`);
  if (!validBase64(data)) throw new Error("upload: attachment data is not valid base64");
  return {
    name,
    mediaType,
    data,
  };
}

function readDataUrl(blob, options, onProgress, onReader) {
  return new Promise((resolve, reject) => {
    const Reader = options.fileReader ?? globalThis.FileReader;
    if (typeof Reader !== "function") {
      reject(new Error("upload: file reading is unavailable in this browser"));
      return;
    }
    const reader = new Reader();
    onReader?.(reader);
    listener(reader, "progress", (event) => {
      const loaded = finiteNumber(event?.loaded, 0);
      const total = finiteNumber(event?.total, 0);
      if (total > 0) onProgress(loaded / total);
    });
    listener(reader, "load", () => resolve(reader.result));
    listener(reader, "error", () =>
      reject(reader.error ?? new Error("upload: file reading failed")),
    );
    listener(reader, "abort", () =>
      reject(new Error("upload: attachment preparation was cancelled")),
    );
    try {
      reader.readAsDataURL(blob);
    } catch (error) {
      reject(error);
    }
  });
}

function canvasBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== "function") {
      reject(new Error("upload: photo resizing is unavailable in this browser"));
      return;
    }
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("upload: photo could not be encoded"));
      },
      "image/jpeg",
      quality,
    );
  });
}

async function resizedImage(file, options, limits, onProgress) {
  const documentValue = documentFor(options);
  const ImageConstructor = options.imageConstructor ?? globalThis.Image;
  const urlApi = urlFor(options);
  if (
    typeof ImageConstructor !== "function" ||
    !documentValue ||
    typeof documentValue.createElement !== "function" ||
    !urlApi ||
    typeof urlApi.createObjectURL !== "function"
  ) {
    throw new Error("upload: photo is too large and resizing is unavailable");
  }
  const sourceUrl = urlApi.createObjectURL(file);
  try {
    const image = new ImageConstructor();
    await new Promise((resolve, reject) => {
      listener(image, "load", resolve);
      listener(image, "error", () => reject(new Error("upload: photo format is unsupported")));
      image.src = sourceUrl;
    });
    const width = finiteNumber(image.naturalWidth, 0);
    const height = finiteNumber(image.naturalHeight, 0);
    if (width <= 0 || height <= 0) throw new Error("upload: photo has no usable dimensions");
    let edge = 1_920;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const scale = Math.min(1, edge / Math.max(width, height));
      const canvas = documentValue.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext?.("2d");
      if (!context) throw new Error("upload: photo resizing is unavailable in this browser");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await canvasBlob(canvas, Math.max(0.46, 0.86 - attempt * 0.08));
      onProgress(0.45 + ((attempt + 1) / 6) * 0.4);
      if (blob.size <= limits.maxPayloadBytes) {
        return {
          blob,
          name: attachmentName(file.name).replace(/\.[^.]+$/u, "") + ".jpg",
          mediaType: "image/jpeg",
        };
      }
      edge = Math.round(edge * 0.82);
    }
    throw new Error(
      `upload: ${displayName(file.name)} could not be reduced below ${formatUploadBytes(limits.maxPayloadBytes)}`,
    );
  } finally {
    if (typeof urlApi.revokeObjectURL === "function") urlApi.revokeObjectURL(sourceUrl);
  }
}

async function defaultReadAttachment(file, options, limits, onProgress, onReader) {
  const size = finiteNumber(file.size, 0);
  const name = attachmentName(file.name);
  if (size > limits.maxInputBytes)
    throw new Error(
      `upload: ${displayName(name)} exceeds the ${formatUploadBytes(limits.maxInputBytes)} input limit`,
    );
  let source = file;
  let mediaType = inputMediaType(file.type);
  let preparedName = name;
  const imageType = mediaType.toLocaleLowerCase().startsWith("image/");
  const supportedImage = SUPPORTED_IMAGE_MEDIA_TYPES.has(mediaType.toLocaleLowerCase());
  if (size > limits.maxPayloadBytes || (imageType && !supportedImage)) {
    if (!imageType)
      throw new Error(
        `upload: ${displayName(name)} exceeds the ${formatUploadBytes(limits.maxPayloadBytes)} attachment limit`,
      );
    const resized = await resizedImage(file, options, limits, onProgress);
    source = resized.blob;
    preparedName = resized.name;
    mediaType = resized.mediaType;
  }
  const dataUrl = await readDataUrl(
    source,
    options,
    (progress) => onProgress(0.45 + progress * 0.5),
    onReader,
  );
  const payload = dataUrlPayload(dataUrl, { ...file, name: preparedName, type: mediaType }, limits);
  onProgress(1);
  return payload;
}

function normalizeReaderResult(result, file, limits) {
  if (typeof result === "string") return dataUrlPayload(result, file, limits);
  if (!result || typeof result !== "object")
    throw new Error("upload: attachment data was unavailable");
  const data = result.data;
  if (typeof data !== "string" || data === "")
    throw new Error("upload: attachment data was unavailable");
  const name = attachmentName(text(result.name, file.name));
  const mediaType = attachmentMediaType(text(result.mediaType, file.type));
  validateAttachmentMetadata(name, mediaType);
  if (data.length > limits.maxEncodedBytes)
    throw new Error(`upload: ${displayName(name)} exceeds the encoded attachment limit`);
  if (!validBase64(data)) throw new Error("upload: attachment data is not valid base64");
  return {
    name,
    mediaType,
    data,
  };
}

function publicItem(item) {
  return {
    id: item.id,
    name: item.name,
    mediaType: item.mediaType,
    size: item.size,
    kind: item.kind,
    status: item.status,
    progress: item.progress,
    ...(item.previewUrl ? { previewUrl: item.previewUrl } : {}),
    ...(item.error ? { error: item.error } : {}),
  };
}

function cancelReader(item) {
  const reader = item.reader;
  item.reader = undefined;
  if (reader && typeof reader.abort === "function") reader.abort();
}

export function createUploadController(options = {}) {
  const config = { ...options };
  const documentValue = documentFor(config);
  const urlApi = urlFor(config);
  const limits = normalizeLimits(config.limits);
  const accepts =
    config.accepts && typeof config.accepts === "object" ? config.accepts : DEFAULT_ACCEPT;
  const state = {
    availability: defaultAvailability(documentValue, config.available ?? config.availability),
    items: [],
    notice: undefined,
    sequence: 0,
  };
  let root;
  let statusNode;
  let listNode;
  let cleanups = [];
  let lifecycle = 0;

  function available(kind) {
    return state.availability.attachments && state.availability[kind];
  }

  function readyPayloads() {
    return state.items
      .filter((item) => item.status === "ready" && item.payload)
      .map((item) => ({ ...item.payload }));
  }

  function detail(reason) {
    return {
      reason,
      attachments: readyPayloads(),
      items: state.items.map(publicItem),
      controller: api,
    };
  }

  function setNotice(message, kind = "info", generation = lifecycle) {
    if (generation !== lifecycle) return;
    const visibleMessage = uploadStatusCopy(message, kind);
    state.notice = visibleMessage ? { message: visibleMessage, kind } : undefined;
    const onStatus = typeof config.onStatus === "function" ? config.onStatus : undefined;
    if (onStatus) onStatus({ message: visibleMessage, kind, controller: api });
    render();
    dispatch(
      root,
      "upload-status",
      { message: visibleMessage, kind, controller: api },
      documentValue,
    );
  }

  async function emitChange(reason, generation = lifecycle) {
    if (generation !== lifecycle) return;
    const change = detail(reason);
    const onChange = typeof config.onChange === "function" ? config.onChange : undefined;
    const onAttachments =
      typeof config.onAttachments === "function" ? config.onAttachments : undefined;
    try {
      if (onChange) await onChange(change);
      if (generation !== lifecycle) return;
      if (onAttachments) await onAttachments(change.attachments, change);
    } catch (error) {
      setNotice(errorText(error, "upload: attachment callback failed"), "error", generation);
    }
    if (generation !== lifecycle) return;
    dispatch(root, "upload-change", change, documentValue);
  }

  function releasePreview(item) {
    if (item.previewUrl && urlApi && typeof urlApi.revokeObjectURL === "function") {
      urlApi.revokeObjectURL(item.previewUrl);
    }
    item.previewUrl = undefined;
  }

  function ensurePreview(item) {
    if (
      item.previewUrl ||
      item.previewFallback ||
      !item.mediaType.toLocaleLowerCase().startsWith("image/")
    )
      return;
    if (!urlApi || typeof urlApi.createObjectURL !== "function") return;
    try {
      item.previewUrl = urlApi.createObjectURL(item.file);
    } catch {
      item.previewUrl = undefined;
    }
  }

  function handlePreviewError(item, previewUrl) {
    if (!state.items.includes(item) || item.removed === true || item.previewUrl !== previewUrl)
      return;
    releasePreview(item);
    item.previewFallback = true;
    render();
  }

  function itemIsCurrent(item, generation = lifecycle) {
    return generation === lifecycle && state.items.includes(item) && item.removed !== true;
  }

  function renderStatus() {
    if (!statusNode) return;
    if (!state.availability.attachments) {
      statusNode.textContent = uploadStatusCopy(
        state.availability.reason ?? "upload: attachments are unavailable",
        "warning",
      );
      statusNode.dataset.kind = "warning";
      return;
    }
    if (state.notice) {
      statusNode.textContent = state.notice.message;
      statusNode.dataset.kind = state.notice.kind;
      return;
    }
    const reading = state.items.filter((item) => item.status === "reading").length;
    const errors = state.items.filter((item) => item.status === "error").length;
    if (reading > 0)
      statusNode.textContent = uploadStatusCopy(
        `upload: preparing ${reading} attachment${reading === 1 ? "" : "s"}`,
      );
    else if (errors > 0)
      statusNode.textContent = uploadStatusCopy(
        `upload: ${errors} attachment${errors === 1 ? "" : "s"} need attention`,
      );
    else if (state.items.length > 0)
      statusNode.textContent = uploadStatusCopy(
        `upload: ${state.items.length} attachment${state.items.length === 1 ? "" : "s"} ready`,
      );
    else
      statusNode.textContent = uploadStatusCopy(
        "upload: photos and files can be added before sending",
      );
    statusNode.dataset.kind = "info";
  }

  function renderItem(item) {
    const element = documentValue.createElement("li");
    element.className = "sypi-upload-item";
    element.dataset.uploadStatus = item.status;
    element.dataset.uploadId = item.id;
    const media = documentValue.createElement("div");
    media.className = "sypi-upload-media";
    if (item.previewUrl) {
      const previewUrl = item.previewUrl;
      const image = documentValue.createElement("img");
      image.className = "sypi-upload-thumb";
      image.alt = "";
      listener(image, "error", () => handlePreviewError(item, previewUrl));
      image.src = previewUrl;
      media.append(image);
    } else {
      const mark = documentValue.createElement("span");
      mark.className = "sypi-upload-mark";
      mark.textContent = item.mediaType.toLocaleLowerCase().startsWith("image/") ? "PHOTO" : "FILE";
      mark.setAttribute("aria-hidden", "true");
      media.append(mark);
    }
    const copy = documentValue.createElement("div");
    copy.className = "sypi-upload-copy";
    const name = documentValue.createElement("strong");
    name.className = "sypi-upload-name";
    name.textContent = item.name;
    const meta = documentValue.createElement("span");
    meta.className = "sypi-upload-meta";
    meta.textContent = `${formatUploadBytes(item.size)} · ${item.status}`;
    copy.append(name, meta);
    if (item.status === "reading") {
      const progress = documentValue.createElement("progress");
      progress.className = "sypi-upload-progress";
      progress.max = 1;
      progress.value = item.progress;
      progress.setAttribute("aria-label", `Preparing ${item.name}`);
      copy.append(progress);
    }
    if (item.error) {
      const error = documentValue.createElement("span");
      error.className = "sypi-upload-error";
      error.setAttribute("role", "alert");
      error.textContent = uploadErrorCopy(item.error);
      copy.append(error);
    }
    const actions = documentValue.createElement("div");
    actions.className = "sypi-upload-item-actions";
    if (item.status === "error") {
      const retry = documentValue.createElement("button");
      retry.type = "button";
      retry.className = "sypi-upload-retry";
      retry.dataset.uploadRetry = item.id;
      retry.textContent = "Retry";
      retry.setAttribute("aria-label", `Retry ${item.name}`);
      actions.append(retry);
    }
    const remove = documentValue.createElement("button");
    remove.type = "button";
    remove.className = "sypi-upload-remove";
    remove.dataset.uploadRemove = item.id;
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${item.name}`);
    actions.append(remove);
    element.append(media, copy, actions);
    return element;
  }

  function render() {
    if (!root) return;
    const active = documentValue?.activeElement;
    const activeItem = active?.closest?.("[data-upload-id]");
    const activeItemId = activeItem?.dataset?.uploadId;
    const activeAction =
      active?.dataset?.uploadRetry !== undefined
        ? "retry"
        : active?.dataset?.uploadRemove !== undefined
          ? "remove"
          : undefined;
    const buttons = root.querySelectorAll("[data-upload-action]");
    buttons.forEach((button) => {
      const kind = canonicalUploadKind(button.dataset.uploadAction);
      const enabled = kind !== undefined && available(kind);
      button.disabled = !enabled;
      if (!enabled)
        button.title = uploadStatusCopy(
          state.availability.reason ?? "upload: this attachment type is unavailable",
          "warning",
        );
      else button.removeAttribute("title");
    });
    renderStatus();
    if (listNode) {
      listNode.replaceChildren(...state.items.map(renderItem));
      listNode.hidden = state.items.length === 0;
    }
    if (activeItemId !== undefined && activeAction !== undefined) {
      const replacement = listNode?.querySelector(
        `[data-upload-id="${activeItemId}"] [data-upload-${activeAction}]`,
      );
      if (replacement && typeof replacement.focus === "function") {
        replacement.focus({ preventScroll: true });
        return;
      }
      const focusTarget =
        typeof config.focusTarget === "function"
          ? config.focusTarget({ reason: activeAction })
          : undefined;
      if (focusTarget && typeof focusTarget.focus === "function") {
        focusTarget.focus({ preventScroll: true });
        return;
      }
      const fallback = root.querySelector("[data-upload-action]");
      if (fallback && typeof fallback.focus === "function") fallback.focus({ preventScroll: true });
    }
  }

  function addInput(kind, accept, capture) {
    const input = documentValue.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = kind !== "camera";
    if (capture) input.setAttribute("capture", capture);
    input.hidden = true;
    input.dataset.uploadInput = kind;
    const change = () => {
      void select(kind, input.files).finally(() => {
        input.value = "";
      });
    };
    input.addEventListener("change", change);
    cleanups.push(() => input.removeEventListener("change", change));
    root.append(input);
  }

  function mount(target) {
    if (!documentValue || !target || typeof target.replaceChildren !== "function")
      throw new Error("upload: controller needs a document target");
    unmount();
    root = documentValue.createElement("section");
    root.className = "sypi-upload";
    root.setAttribute("aria-label", "Attachments");
    const toolbar = documentValue.createElement("div");
    toolbar.className = "sypi-upload-toolbar";
    toolbar.setAttribute("role", "group");
    toolbar.setAttribute("aria-label", "Add attachments");
    for (const [kind, label] of [
      ["photo", "Photos"],
      ["camera", "Camera"],
      ["file", "Files"],
    ]) {
      const button = documentValue.createElement("button");
      button.type = "button";
      button.className = "sypi-upload-action";
      button.dataset.uploadAction = kind;
      button.textContent = label;
      button.addEventListener("click", () => void open(kind));
      toolbar.append(button);
    }
    statusNode = documentValue.createElement("p");
    statusNode.className = "sypi-upload-status";
    statusNode.setAttribute("role", "status");
    statusNode.setAttribute("aria-live", "polite");
    listNode = documentValue.createElement("ul");
    listNode.className = "sypi-upload-list";
    listNode.setAttribute("aria-label", "Selected attachments");
    root.append(toolbar, statusNode, listNode);
    addInput("photo", uploadAccept("photo", accepts));
    addInput("camera", uploadAccept("camera", accepts), "environment");
    addInput("file", uploadAccept("file", accepts));
    const click = (event) => {
      if (!event?.target || typeof event.target.closest !== "function") return;
      const remove = event.target.closest("[data-upload-remove]");
      if (remove) {
        removeAttachment(remove.dataset.uploadRemove);
        return;
      }
      const retry = event.target.closest("[data-upload-retry]");
      if (retry) void retryAttachment(retry.dataset.uploadRetry);
    };
    root.addEventListener("click", click);
    cleanups.push(() => root?.removeEventListener("click", click));
    target.replaceChildren(root);
    for (const item of state.items) ensurePreview(item);
    render();
    return api;
  }

  function unmount() {
    lifecycle += 1;
    for (const cleanup of cleanups.splice(0)) cleanup();
    if (root?.parentNode && typeof root.parentNode.removeChild === "function")
      root.parentNode.removeChild(root);
    for (const item of state.items) {
      cancelReader(item);
      if (item.status === "reading") {
        item.status = "error";
        item.progress = 0;
        item.error = "upload: preparation was interrupted; retry attachment";
      }
      releasePreview(item);
    }
    root = undefined;
    statusNode = undefined;
    listNode = undefined;
  }

  function setAvailability(value) {
    state.availability = defaultAvailability(documentValue, value);
    render();
    return { ...state.availability };
  }

  function open(kind) {
    const normalized = canonicalUploadKind(kind);
    if (!normalized || !available(normalized)) {
      const message =
        state.availability.reason ??
        `upload: ${normalized ?? "this"} attachment type is unavailable`;
      setNotice(message, "warning");
      return { ok: false, reason: "unavailable", message };
    }
    const input = root?.querySelector(`[data-upload-input="${normalized}"]`);
    if (!input || typeof input.click !== "function") {
      const message = "upload: attachment picker is unavailable until mounted";
      setNotice(message, "warning");
      return { ok: false, reason: "unmounted", message };
    }
    input.click();
    return { ok: true, kind: normalized };
  }

  async function processItem(item) {
    const generation = lifecycle;
    try {
      const report = (value) => {
        if (!itemIsCurrent(item, generation)) return;
        item.progress = clampProgress(value);
        render();
      };
      const supplied =
        typeof config.readFile === "function"
          ? await config.readFile(item.file, report)
          : await defaultReadAttachment(item.file, config, limits, report, (reader) => {
              item.reader = reader;
            });
      item.reader = undefined;
      if (!itemIsCurrent(item, generation)) return;
      item.payload = normalizeReaderResult(
        supplied,
        { ...item.file, name: item.name, type: item.mediaType },
        limits,
      );
      item.mediaType = item.payload.mediaType;
      ensurePreview(item);
      item.status = "ready";
      item.progress = 1;
      item.error = undefined;
      if (!state.items.some((candidate) => candidate.status === "error")) state.notice = undefined;
      render();
      await emitChange("ready", generation);
    } catch (error) {
      item.reader = undefined;
      if (!itemIsCurrent(item, generation)) return;
      item.status = "error";
      item.progress = 0;
      item.error = errorText(error);
      render();
      setNotice(item.error, "error");
    }
  }

  async function select(kind, value) {
    const normalized = canonicalUploadKind(kind);
    if (!normalized || !available(normalized)) {
      const message =
        state.availability.reason ??
        `upload: ${normalized ?? "this"} attachment type is unavailable`;
      setNotice(message, "warning");
      return {
        ok: false,
        reason: "unavailable",
        message,
        attachments: readyPayloads(),
        rejected: [],
      };
    }
    const files = filesFrom(value).filter(isFileLike);
    if (files.length === 0) {
      const message = `upload: no ${normalized === "file" ? "files" : "photos"} selected`;
      setNotice(message, "warning");
      return { ok: false, reason: "empty", message, attachments: readyPayloads(), rejected: [] };
    }
    const rejected = [];
    const slots = Math.max(0, limits.maxCount - state.items.length);
    if (slots === 0) {
      const message = `upload: remove an attachment before adding another; ${limits.maxCount} is the limit`;
      setNotice(message, "warning");
      return {
        ok: false,
        reason: "count",
        message,
        attachments: readyPayloads(),
        rejected: files.map((file) => ({ name: displayName(file.name), reason: message })),
      };
    }
    const accepted = [];
    for (const file of files) {
      const name = attachmentName(file.name);
      const rejectedName = displayName(name);
      if (accepted.length >= slots) {
        rejected.push({
          name: rejectedName,
          reason: `upload: ${limits.maxCount} attachments is the limit`,
        });
        continue;
      }
      if (name.length === 0 || name.length > MESSAGE_ATTACHMENT_LIMITS.maxNameLength) {
        rejected.push({ name: rejectedName, reason: "upload: attachment filename is invalid" });
        continue;
      }
      let mediaType;
      try {
        mediaType = inputMediaType(file.type);
        validateAttachmentMetadata(name, mediaType);
      } catch (error) {
        rejected.push({ name: rejectedName, reason: errorText(error) });
        continue;
      }
      if (!uploadFileAccepted(file, normalized, accepts)) {
        rejected.push({
          name: rejectedName,
          reason: `upload: ${rejectedName} is not an accepted ${normalized}`,
        });
        continue;
      }
      if (file.size > limits.maxInputBytes) {
        rejected.push({
          name: rejectedName,
          reason: `upload: ${rejectedName} exceeds the ${formatUploadBytes(limits.maxInputBytes)} input limit`,
        });
        continue;
      }
      accepted.push(file);
    }
    for (const item of rejected) setNotice(item.reason, "warning");
    if (accepted.length === 0) {
      render();
      return { ok: false, reason: "rejected", attachments: readyPayloads(), rejected };
    }
    const pending = accepted.map((file) => {
      const item = {
        id: `upload-${state.sequence + 1}`,
        file,
        name: attachmentName(file.name),
        mediaType: inputMediaType(file.type),
        size: file.size,
        kind: normalized,
        status: "reading",
        progress: 0,
        payload: undefined,
        previewUrl: undefined,
        error: undefined,
        removed: false,
      };
      state.sequence += 1;
      state.items.push(item);
      ensurePreview(item);
      return item;
    });
    render();
    await Promise.all(pending.map(processItem));
    const attachments = readyPayloads();
    const ok = pending.some((item) => item.status === "ready");
    return { ok, attachments, rejected, ...(ok ? {} : { reason: "read" }) };
  }

  function removeAttachment(id) {
    const item = state.items.find((candidate) => candidate.id === id);
    if (!item) return false;
    item.removed = true;
    cancelReader(item);
    releasePreview(item);
    state.items = state.items.filter((candidate) => candidate !== item);
    if (!state.items.some((candidate) => candidate.status === "error")) state.notice = undefined;
    render();
    void emitChange("removed", lifecycle);
    return true;
  }

  async function retryAttachment(id) {
    const item = state.items.find((candidate) => candidate.id === id);
    if (!item || item.status !== "error") return { ok: false, reason: "not-retryable" };
    item.status = "reading";
    item.progress = 0;
    item.error = undefined;
    ensurePreview(item);
    render();
    await processItem(item);
    const attachments = readyPayloads();
    return {
      ok: item.status === "ready",
      attachments,
      rejected: [],
      ...(item.status === "ready" ? {} : { reason: "read" }),
    };
  }

  function clear() {
    lifecycle += 1;
    for (const item of state.items) {
      item.removed = true;
      cancelReader(item);
      releasePreview(item);
    }
    state.items = [];
    state.notice = undefined;
    render();
    void emitChange("cleared", lifecycle);
  }

  function restore(attachments) {
    if (!Array.isArray(attachments)) return false;
    lifecycle += 1;
    for (const item of state.items) {
      item.removed = true;
      cancelReader(item);
      releasePreview(item);
    }
    state.items = attachments
      .filter(
        (attachment) =>
          attachment &&
          typeof attachment === "object" &&
          typeof attachment.name === "string" &&
          typeof attachment.mediaType === "string" &&
          typeof attachment.data === "string",
      )
      .slice(0, limits.maxCount)
      .map((attachment, index) => ({
        id: `upload-${state.sequence + index + 1}`,
        file: undefined,
        name: attachment.name,
        mediaType: attachment.mediaType,
        size: Math.floor((attachment.data.length * 3) / 4),
        kind: attachment.mediaType.toLocaleLowerCase().startsWith("image/") ? "photo" : "file",
        status: "ready",
        progress: 1,
        payload: {
          name: attachment.name,
          mediaType: attachment.mediaType,
          data: attachment.data,
        },
        previewUrl: undefined,
        error: undefined,
        removed: false,
      }));
    state.sequence += state.items.length;
    state.notice = undefined;
    render();
    void emitChange("restored", lifecycle);
    return true;
  }

  function getState() {
    return {
      availability: { ...state.availability },
      items: state.items.map(publicItem),
      attachments: readyPayloads(),
      limits: { ...limits },
    };
  }

  const api = {
    mount,
    unmount,
    destroy() {
      clear();
      unmount();
    },
    open,
    select,
    remove: removeAttachment,
    retry: retryAttachment,
    clear,
    restore,
    setAvailability,
    getState,
    getAttachments: readyPayloads,
  };
  return api;
}

export const UPLOAD_LIMITS = DEFAULT_LIMITS;
export const DEFAULT_UPLOAD_ACCEPT = DEFAULT_ACCEPT;
export default createUploadController;
