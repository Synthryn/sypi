const INSTALL_GUIDANCE = Object.freeze({
  ios: Object.freeze({
    title: "Add SyPi to your Home Screen",
    steps: Object.freeze([
      "Open this private link in Safari.",
      "Tap Share, then Add to Home Screen.",
      "Tap Add to keep SyPi on your Home Screen.",
    ]),
  }),
  android: Object.freeze({
    title: "Install SyPi",
    steps: Object.freeze([
      "Open this private link in Chrome.",
      "Open the browser menu, then choose Install app.",
      "Confirm Install.",
    ]),
  }),
});

const DEFAULT_SERVICE_WORKER = "sw.js";

function valueRecord(value) {
  return value !== null && typeof value === "object" ? value : {};
}

function defaultDocument() {
  return typeof globalThis.document === "object" ? globalThis.document : undefined;
}

function defaultNavigator() {
  return typeof globalThis.navigator === "object" ? globalThis.navigator : undefined;
}

function defaultWindow(documentValue) {
  return documentValue?.defaultView ?? globalThis;
}

function platformFor(navigatorValue) {
  const source = valueRecord(navigatorValue);
  const userAgent = String(source.userAgent ?? "").toLowerCase();
  const platform = String(source.userAgentData?.platform ?? source.platform ?? "").toLowerCase();
  const touchMac = platform.includes("mac") && Number(source.maxTouchPoints ?? 0) > 1;
  if (/iphone|ipad|ipod/u.test(userAgent) || touchMac) return "ios";
  if (/android/u.test(userAgent) || platform.includes("android")) return "android";
  if (platform !== "" || userAgent !== "") return "desktop";
  return "other";
}

function isStandalone(documentValue, navigatorValue, windowValue) {
  if (navigatorValue?.standalone === true) return true;
  try {
    return windowValue?.matchMedia?.("(display-mode: standalone)")?.matches === true;
  } catch {
    return false;
  }
}

function isOnline(navigatorValue) {
  return navigatorValue?.onLine !== false;
}

function statusText(error) {
  return error instanceof Error ? error.message : String(error ?? "");
}

function eventData(event) {
  const data = event?.data;
  return valueRecord(data);
}

function installResult(ok, reason) {
  return Object.freeze({ ok, reason });
}

function updateResult(ok, reason) {
  return Object.freeze({ ok, reason });
}

function promptSupported(windowValue, platform) {
  return platform !== "ios" && typeof windowValue?.addEventListener === "function";
}

export function getInstallGuidance(platform) {
  if (platform !== "ios" && platform !== "android") return undefined;
  const guidance = INSTALL_GUIDANCE[platform];
  return { title: guidance.title, steps: [...guidance.steps] };
}

export function detectInstallCapabilities(options = {}) {
  const documentValue = options.document ?? defaultDocument();
  const navigatorValue = options.navigator ?? defaultNavigator();
  const windowValue = options.window ?? defaultWindow(documentValue);
  const platform = platformFor(navigatorValue);
  const installed = isStandalone(documentValue, navigatorValue, windowValue);
  const guidance = getInstallGuidance(platform);
  return {
    platform,
    installed,
    online: isOnline(navigatorValue),
    promptSupported: promptSupported(windowValue, platform),
    guidance,
  };
}

export function createInstallController(options = {}) {
  const documentValue = options.document ?? defaultDocument();
  const navigatorValue = options.navigator ?? defaultNavigator();
  const windowValue = options.window ?? defaultWindow(documentValue);
  const serviceWorkers = options.serviceWorker ?? navigatorValue?.serviceWorker;
  const platform = platformFor(navigatorValue);
  const listeners = new Set();
  let deferredPrompt;
  let registrationValue = options.registration;
  let serviceWorkerState = registrationValue ? "ready" : serviceWorkers ? "idle" : "unsupported";
  let serviceWorkerError = "";
  let updateReady = Boolean(registrationValue?.waiting);
  let offlineReady = Boolean(registrationValue?.active);
  let destroyed = false;
  let installState = isStandalone(documentValue, navigatorValue, windowValue)
    ? "installed"
    : "unavailable";
  const cleanups = [];

  function pendingWork() {
    if (typeof options.hasPendingWork !== "function") return false;
    try {
      return options.hasPendingWork() === true;
    } catch {
      return true;
    }
  }

  function snapshot() {
    const installed = isStandalone(documentValue, navigatorValue, windowValue);
    const guidance = getInstallGuidance(platform);
    const promptAvailable = deferredPrompt !== undefined;
    return {
      platform,
      online: isOnline(navigatorValue),
      installed,
      installState: installed ? "installed" : installState,
      promptAvailable,
      promptSupported: promptSupported(windowValue, platform),
      guidance,
      serviceWorker: serviceWorkerState,
      serviceWorkerError,
      offlineReady,
      updateReady,
      updateBlocked: updateReady && pendingWork(),
    };
  }

  function notify() {
    if (destroyed) return;
    const value = snapshot();
    for (const listener of listeners) listener(value);
    if (typeof options.onChange === "function") options.onChange(value);
  }

  function setInstallState(value) {
    installState = value;
    notify();
  }

  function markUpdateReady() {
    updateReady = true;
    serviceWorkerState = "waiting";
    notify();
  }

  function observeInstalling(worker) {
    if (typeof worker?.addEventListener !== "function") return;
    const onStateChange = () => {
      if (worker.state === "installed" && serviceWorkers?.controller) markUpdateReady();
    };
    worker.addEventListener("statechange", onStateChange);
    cleanups.push(() => worker.removeEventListener?.("statechange", onStateChange));
  }

  function observeRegistration(value) {
    registrationValue = value;
    offlineReady = Boolean(value?.active);
    if (value?.waiting) markUpdateReady();
    if (typeof value?.addEventListener === "function") {
      const onUpdateFound = () => observeInstalling(value.installing);
      value.addEventListener("updatefound", onUpdateFound);
      cleanups.push(() => value.removeEventListener?.("updatefound", onUpdateFound));
    }
    observeInstalling(value?.installing);
    serviceWorkerState = value?.waiting ? "waiting" : "ready";
    notify();
  }

  function onBeforeInstall(event) {
    if (typeof event?.preventDefault !== "function") return;
    event.preventDefault();
    deferredPrompt = event;
    setInstallState("prompt");
  }

  function onInstalled() {
    deferredPrompt = undefined;
    setInstallState("installed");
  }

  function onOnline() {
    notify();
  }

  function onOffline() {
    notify();
  }

  function onControllerChange() {
    updateReady = false;
    offlineReady = true;
    serviceWorkerState = "ready";
    notify();
  }

  function onServiceWorkerMessage(event) {
    const data = eventData(event);
    if (data.type === "sypi:sw-update-ready") markUpdateReady();
    if (data.type === "sypi:sw-updated") {
      updateReady = false;
      offlineReady = true;
      serviceWorkerState = "ready";
      notify();
    }
  }

  async function register() {
    if (destroyed || registrationValue) return registrationValue;
    if (typeof serviceWorkers?.register !== "function") {
      serviceWorkerState = "unsupported";
      notify();
      return undefined;
    }
    serviceWorkerState = "registering";
    serviceWorkerError = "";
    notify();
    try {
      const registered = await serviceWorkers.register(
        options.serviceWorkerUrl ?? DEFAULT_SERVICE_WORKER,
      );
      observeRegistration(registered);
      return registered;
    } catch (error) {
      serviceWorkerState = "error";
      serviceWorkerError = statusText(error);
      notify();
      return undefined;
    }
  }

  async function install() {
    if (isStandalone(documentValue, navigatorValue, windowValue)) {
      setInstallState("installed");
      return installResult(false, "installed");
    }
    if (deferredPrompt === undefined || typeof deferredPrompt.prompt !== "function") {
      setInstallState("guidance");
      return installResult(false, platform === "ios" ? "ios-guidance" : "install-unavailable");
    }
    const prompt = deferredPrompt;
    deferredPrompt = undefined;
    setInstallState("prompting");
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      const accepted = choice?.outcome === "accepted";
      setInstallState(accepted ? "accepted" : "dismissed");
      return installResult(accepted, accepted ? "accepted" : "dismissed");
    } catch (error) {
      setInstallState("error");
      return installResult(false, statusText(error) || "install-failed");
    }
  }

  async function activateUpdate() {
    if (!updateReady && !registrationValue?.waiting) return updateResult(false, "no-update");
    if (pendingWork()) {
      notify();
      return updateResult(false, "pending-work");
    }
    const waiting = registrationValue?.waiting;
    if (!waiting || typeof waiting.postMessage !== "function")
      return updateResult(false, "waiting-worker-missing");
    try {
      waiting.postMessage.call(waiting, { type: "sypi:activate-update", confirmed: true });
      return updateResult(true, "activation-requested");
    } catch (error) {
      serviceWorkerError = statusText(error);
      notify();
      return updateResult(false, serviceWorkerError || "activation-failed");
    }
  }

  if (typeof windowValue?.addEventListener === "function") {
    if (promptSupported(windowValue, platform))
      windowValue.addEventListener("beforeinstallprompt", onBeforeInstall);
    windowValue.addEventListener("appinstalled", onInstalled);
    windowValue.addEventListener("online", onOnline);
    windowValue.addEventListener("offline", onOffline);
  }
  if (typeof serviceWorkers?.addEventListener === "function") {
    serviceWorkers.addEventListener("message", onServiceWorkerMessage);
    serviceWorkers.addEventListener("controllerchange", onControllerChange);
  }
  if (registrationValue) observeRegistration(registrationValue);

  const ready = options.register === false ? Promise.resolve(registrationValue) : register();
  notify();

  return {
    ready,
    install,
    activateUpdate,
    register,
    getStatus: snapshot,
    subscribe(listener) {
      if (destroyed) return () => false;
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (promptSupported(windowValue, platform))
        windowValue?.removeEventListener?.("beforeinstallprompt", onBeforeInstall);
      windowValue?.removeEventListener?.("appinstalled", onInstalled);
      windowValue?.removeEventListener?.("online", onOnline);
      windowValue?.removeEventListener?.("offline", onOffline);
      serviceWorkers?.removeEventListener?.("message", onServiceWorkerMessage);
      serviceWorkers?.removeEventListener?.("controllerchange", onControllerChange);
      for (const cleanup of cleanups.splice(0)) cleanup();
      listeners.clear();
    },
  };
}

export default createInstallController;
