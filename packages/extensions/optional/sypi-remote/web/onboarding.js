const PAIRING_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/u;

const DEFAULT_MESSAGES = {
  ready: "Your private link is ready.",
  missing: "Open a fresh pairing link from your SyPi host to connect this device.",
  pairing: "Creating a device key and connecting to SyPi.",
  paired: "This device is paired. Opening SyPi.",
  offline: "You are offline. Reconnect, then retry pairing.",
  retry: "SyPi could not be reached. Check the private connection, then retry.",
  revoked: "This pairing link is no longer valid. Generate a new link in SyPi.",
  unsupported: "This browser cannot create the secure device key needed for pairing.",
};

function resolveUrl(value, baseHref) {
  if (value instanceof URL) return new URL(value.href);
  const source = typeof value === "string" ? value : String(value ?? "");
  return new URL(source || baseHref || "http://localhost/", baseHref);
}

function pairValue(url) {
  const hash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
  const hashValue = new URLSearchParams(hash).get("pair") ?? url.searchParams.get("pair");
  const token = hashValue?.trim();
  return token && PAIRING_TOKEN_PATTERN.test(token) ? token : undefined;
}

/** Read a one-time pairing ticket without exposing it in a rendered value. */
export function readPairingToken(value = globalThis.location?.href, baseHref) {
  try {
    return pairValue(resolveUrl(value, baseHref ?? globalThis.document?.baseURI));
  } catch {
    return undefined;
  }
}

/** Return a URL with pairing credentials removed from both hash and query. */
export function scrubPairingUrl(value = globalThis.location?.href, baseHref) {
  const url = resolveUrl(value, baseHref ?? globalThis.document?.baseURI);
  const hash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
  const hashParams = new URLSearchParams(hash);
  hashParams.delete("pair");
  url.searchParams.delete("pair");
  url.hash = hashParams.toString();
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Copy only the safe app address; the one-time pairing ticket is never copied. */
export async function copySafeLink(clipboard, value, baseHref) {
  if (!clipboard || typeof clipboard.writeText !== "function") {
    throw new Error("clipboard is unavailable");
  }
  await clipboard.writeText(scrubPairingUrl(value, baseHref));
}

function defaultDeviceName(navigatorValue) {
  return navigatorValue?.platform?.trim() || "browser";
}

function cleanDeviceName(value, fallback) {
  const name = String(value ?? "")
    .trim()
    .replace(/\s+/gu, " ");
  return (name || fallback).slice(0, 64);
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error ?? "");
}

function pairingError(error, context) {
  const message = errorText(error).toLowerCase();
  if (context.secureContext === false || message.includes("secure context")) {
    return DEFAULT_MESSAGES.unsupported;
  }
  if (context.hasCrypto === false || message.includes("webcrypto")) {
    return DEFAULT_MESSAGES.unsupported;
  }
  if (
    context.status === 401 ||
    context.status === 409 ||
    /expired|invalid pairing|revoked/u.test(message)
  ) {
    return DEFAULT_MESSAGES.revoked;
  }
  if (
    context.online === false ||
    error instanceof TypeError ||
    /network|fetch failed|unreachable/u.test(message)
  ) {
    return DEFAULT_MESSAGES.retry;
  }
  return DEFAULT_MESSAGES.retry;
}

function responseStatus(response) {
  return typeof response?.status === "number" ? response.status : undefined;
}

async function readPayload(response) {
  try {
    const payload = await response.json();
    return payload && typeof payload === "object" ? payload : {};
  } catch {
    return {};
  }
}

function payloadError(payload) {
  return typeof payload.error === "string" ? payload.error : "pairing request failed";
}

function createIdentity(device, privateKey, vapidPublicKey) {
  return { device, privateKey, vapidPublicKey };
}

function supportsInstallInstructions(navigatorValue) {
  const agent = String(navigatorValue?.userAgent ?? "").toLowerCase();
  return {
    apple: /iphone|ipad|ipod|macintosh/u.test(agent),
    android: /android/u.test(agent),
  };
}

function installMarkup() {
  return `
    <section class="onboarding-install" aria-labelledby="onboarding-install-title">
      <div class="onboarding-section-heading">
        <h2 id="onboarding-install-title">Install for quick access</h2>
        <p>Keep this private workspace one tap away. Installation is optional.</p>
      </div>
      <button class="onboarding-install-button" type="button" data-onboarding-install hidden>
        Install SyPi
      </button>
      <p class="onboarding-install-status" data-onboarding-install-status role="status" aria-live="polite"></p>
      <div class="onboarding-guidance" data-onboarding-guidance>
        <details data-platform="apple">
          <summary>iPhone or iPad</summary>
          <ol>
            <li>Open this page in Safari.</li>
            <li>Tap Share, then Add to Home Screen.</li>
            <li>Tap Add to keep SyPi on your Home Screen.</li>
          </ol>
        </details>
        <details data-platform="android">
          <summary>Android</summary>
          <ol>
            <li>Open this page in Chrome.</li>
            <li>Tap the menu, then Install app.</li>
            <li>Confirm Install.</li>
          </ol>
        </details>
      </div>
    </section>`;
}

function onboardingMarkup() {
  return `
    <div class="onboarding-shell" data-onboarding-shell>
      <h1>Connect this device</h1>
      <p class="onboarding-lede" data-onboarding-lede>
        Pair this browser with your private SyPi host. No account or API key is required.
      </p>
      <section class="onboarding-pairing" aria-labelledby="onboarding-pairing-title">
        <h2 id="onboarding-pairing-title">Pair with SyPi</h2>
        <form class="onboarding-form" data-onboarding-form novalidate>
          <label for="onboarding-device-name">Device name</label>
          <input
            id="onboarding-device-name"
            name="device-name"
            type="text"
            autocomplete="nickname"
            enterkeyhint="go"
            maxlength="64"
            required
            data-onboarding-device-name
          />
          <p class="onboarding-help">This name identifies the browser in your SyPi host.</p>
          <button class="onboarding-primary" type="submit" data-onboarding-submit>Pair device</button>
          <p class="onboarding-status" data-onboarding-status role="status" aria-live="polite"></p>
          <p class="onboarding-error" data-onboarding-error role="alert"></p>
        </form>
      </section>
      ${installMarkup()}
    </div>`;
}

function setButton(button, state) {
  if (!(button instanceof HTMLElement)) return;
  button.disabled = state === "pairing";
  button.textContent = state === "pairing" ? "Pairing device" : "Pair device";
}

function revealGuidance(root, platform) {
  root.querySelectorAll("[data-platform]").forEach((details) => {
    if (!(details instanceof HTMLDetailsElement)) return;
    details.open = platform[details.dataset.platform] === true;
  });
}

function defaultFetch(fetchValue) {
  if (typeof fetchValue === "function") return fetchValue;
  return globalThis.fetch.bind(globalThis);
}

function defaultCrypto(cryptoValue) {
  return cryptoValue ?? globalThis.crypto;
}

function isOnline(navigatorValue) {
  return navigatorValue?.onLine !== false;
}

/**
 * Mount the task-first pairing/install gate. The app owns persistence and the
 * paired workspace; `onPaired` receives the generated identity at the handoff.
 */
export function mountOnboarding(root, options = {}) {
  if (!(root instanceof Element)) throw new TypeError("onboarding root must be an Element");
  const documentValue = options.document ?? root.ownerDocument;
  const navigatorValue = options.navigator ?? globalThis.navigator;
  const locationValue = options.location ?? globalThis.location;
  const historyValue = options.history ?? globalThis.history;
  const cryptoValue = defaultCrypto(options.crypto);
  const fetchValue = defaultFetch(options.fetch);
  const baseHref = options.baseHref ?? documentValue.baseURI;
  const secureContext = options.secureContext ?? globalThis.isSecureContext;
  const candidateToken = options.token ?? readPairingToken(locationValue?.href, baseHref);
  const token =
    typeof candidateToken === "string" && PAIRING_TOKEN_PATTERN.test(candidateToken)
      ? candidateToken
      : undefined;
  const fallbackName = cleanDeviceName(options.deviceName, defaultDeviceName(navigatorValue));
  const onPaired = typeof options.onPaired === "function" ? options.onPaired : () => {};
  const onStateChange =
    typeof options.onStateChange === "function" ? options.onStateChange : () => {};
  const pairEndpoint = options.pairEndpoint ?? new URL("api/pair", baseHref).href;
  let deferredInstall;
  let destroyed = false;
  let online = isOnline(navigatorValue);
  let status = token ? (online ? "ready" : "offline") : "missing";
  let requestStatus;
  const eventTarget = documentValue.defaultView ?? globalThis;

  root.replaceChildren();
  root.classList.add("onboarding-root");
  root.insertAdjacentHTML("afterbegin", onboardingMarkup());
  const shell = root.querySelector("[data-onboarding-shell]");
  const form = root.querySelector("[data-onboarding-form]");
  const nameInput = root.querySelector("[data-onboarding-device-name]");
  const submit = root.querySelector("[data-onboarding-submit]");
  const statusElement = root.querySelector("[data-onboarding-status]");
  const errorElement = root.querySelector("[data-onboarding-error]");
  const lede = root.querySelector("[data-onboarding-lede]");
  const installButton = root.querySelector("[data-onboarding-install]");
  const installStatus = root.querySelector("[data-onboarding-install-status]");
  const platform = supportsInstallInstructions(navigatorValue);
  if (
    !(shell instanceof Element) ||
    !(form instanceof HTMLFormElement) ||
    !(nameInput instanceof HTMLInputElement)
  ) {
    throw new Error("onboarding markup failed to mount");
  }
  if (
    !(submit instanceof HTMLButtonElement) ||
    !(statusElement instanceof Element) ||
    !(errorElement instanceof Element)
  ) {
    throw new Error("onboarding controls failed to mount");
  }
  nameInput.value = fallbackName;
  revealGuidance(root, platform);

  const render = () => {
    if (destroyed) return;
    const message = DEFAULT_MESSAGES[status] ?? DEFAULT_MESSAGES.retry;
    statusElement.textContent = message;
    errorElement.textContent =
      status === "retry" || status === "revoked" || status === "unsupported" ? message : "";
    errorElement.hidden = errorElement.textContent === "";
    setButton(submit, status);
    submit.textContent =
      status === "pairing" ? "Pairing device" : status === "paired" ? "Paired" : "Pair device";
    submit.disabled = status === "pairing" || status === "paired";
    nameInput.disabled = status === "pairing" || status === "paired";
    if (lede instanceof Element) {
      lede.textContent = token
        ? "Pair this browser with your private SyPi host. No account or API key is required."
        : DEFAULT_MESSAGES.missing;
    }
    onStateChange({ status, online, tokenPresent: token !== undefined });
  };

  const scrubAddress = () => {
    if (!token || typeof historyValue?.replaceState !== "function" || !locationValue?.href) return;
    try {
      historyValue.replaceState(null, "", scrubPairingUrl(locationValue.href, baseHref));
    } catch {
      // History may be unavailable in an embedded document; the ticket remains out of the DOM.
    }
  };

  const setStatus = (nextStatus) => {
    status = nextStatus;
    render();
  };

  const pair = async () => {
    if (destroyed || requestStatus === "pairing") return;
    if (token === undefined) {
      setStatus("missing");
      return;
    }
    if (!online) {
      setStatus("offline");
      return;
    }
    requestStatus = "pairing";
    setStatus("pairing");
    try {
      if (secureContext === false || !cryptoValue?.subtle) {
        throw new Error("secure context or WebCrypto is unavailable");
      }
      const keyPair = await cryptoValue.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      );
      const privateKey = await cryptoValue.subtle.exportKey("jwk", keyPair.privateKey);
      const publicKey = await cryptoValue.subtle.exportKey("jwk", keyPair.publicKey);
      const response = await fetchValue(pairEndpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ticket: token,
          name: cleanDeviceName(nameInput.value, fallbackName),
          publicKey,
        }),
      });
      const payload = await readPayload(response);
      const responseCode = responseStatus(response);
      if (!response.ok) {
        const failure = new Error(payloadError(payload));
        failure.status = responseCode;
        throw failure;
      }
      const identity = createIdentity(payload.device, privateKey, payload.vapidPublicKey);
      if (typeof options.saveIdentity === "function") await options.saveIdentity(identity);
      setStatus("paired");
      await onPaired(identity);
    } catch (error) {
      const responseCode = typeof error?.status === "number" ? error.status : undefined;
      status =
        secureContext === false || !cryptoValue?.subtle
          ? "unsupported"
          : responseCode === 401 || responseCode === 409
            ? "revoked"
            : online
              ? "retry"
              : "offline";
      const message = pairingError(error, {
        hasCrypto: Boolean(cryptoValue?.subtle),
        online,
        secureContext,
        status: responseCode,
      });
      statusElement.textContent = message;
      errorElement.textContent = message;
      errorElement.hidden = false;
      setButton(submit, status);
      submit.disabled = false;
      nameInput.disabled = false;
      onStateChange({ status, online, tokenPresent: token !== undefined });
    } finally {
      requestStatus = undefined;
    }
  };

  const onSubmit = (event) => {
    event.preventDefault();
    void pair();
  };
  const onOnline = () => {
    online = true;
    if (status === "offline") status = token ? "ready" : "missing";
    render();
  };
  const onOffline = () => {
    online = false;
    if (status === "pairing" || status === "ready") status = "offline";
    render();
  };
  const onBeforeInstall = (event) => {
    event.preventDefault();
    deferredInstall = event;
    if (installButton instanceof HTMLButtonElement) installButton.hidden = false;
  };
  const onInstalled = () => {
    deferredInstall = undefined;
    if (installButton instanceof HTMLButtonElement) installButton.hidden = true;
    if (installStatus instanceof Element)
      installStatus.textContent = "SyPi is installed on this device.";
  };
  const onInstallClick = () => void install();
  const install = async () => {
    if (!deferredInstall || typeof deferredInstall.prompt !== "function") {
      if (installStatus instanceof Element)
        installStatus.textContent = "Use the device instructions below to install SyPi.";
      return;
    }
    const prompt = deferredInstall;
    deferredInstall = undefined;
    if (installButton instanceof HTMLButtonElement) installButton.hidden = true;
    await prompt.prompt();
    await prompt.userChoice?.catch(() => undefined);
  };

  form.addEventListener("submit", onSubmit);
  eventTarget.addEventListener?.("online", onOnline);
  eventTarget.addEventListener?.("offline", onOffline);
  eventTarget.addEventListener?.("beforeinstallprompt", onBeforeInstall);
  eventTarget.addEventListener?.("appinstalled", onInstalled);
  installButton?.addEventListener("click", onInstallClick);
  scrubAddress();
  render();
  if (token && options.autoPair !== false) queueMicrotask(() => void pair());

  return {
    pair,
    install,
    setConnection(connected) {
      online = connected;
      if (!connected) status = "offline";
      else if (status === "offline") status = token ? "ready" : "missing";
      render();
    },
    getState() {
      return { status, online, tokenPresent: token !== undefined };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      form.removeEventListener("submit", onSubmit);
      eventTarget.removeEventListener?.("online", onOnline);
      eventTarget.removeEventListener?.("offline", onOffline);
      eventTarget.removeEventListener?.("beforeinstallprompt", onBeforeInstall);
      eventTarget.removeEventListener?.("appinstalled", onInstalled);
      installButton?.removeEventListener("click", onInstallClick);
      root.replaceChildren();
    },
  };
}
