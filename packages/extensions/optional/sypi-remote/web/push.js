const DEFAULT_SUBSCRIBE_PATH = "api/push";

function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function state(statusValue, reason, permission) {
  return {
    status: statusValue,
    ...(reason === undefined ? {} : { reason }),
    ...(permission === undefined ? {} : { permission }),
  };
}

export function detectPushCapabilities(input = {}) {
  const navigatorValue = input.navigator ?? globalThis.navigator;
  const windowValue = input.window ?? globalThis.window;
  const notification = input.Notification ?? globalThis.Notification;
  if (
    !navigatorValue?.serviceWorker ||
    typeof navigatorValue.serviceWorker.ready?.then !== "function"
  )
    return { available: false, reason: "service worker notifications are unavailable" };
  if (!windowValue?.PushManager && !globalThis.PushManager)
    return { available: false, reason: "push notifications are unavailable in this browser" };
  if (!notification || typeof notification.requestPermission !== "function")
    return { available: false, reason: "browser notification permission is unavailable" };
  return {
    available: true,
    permission: typeof notification.permission === "string" ? notification.permission : "default",
  };
}

function base64UrlBytes(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/u.test(value))
    throw new Error("push: server VAPID key is invalid");
  const padded = `${value.replaceAll("-", "+").replaceAll("_", "/")}${"=".repeat((4 - (value.length % 4)) % 4)}`;
  const binary = globalThis.atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  if (bytes.length !== 65) throw new Error("push: server VAPID key is invalid");
  return bytes;
}

function subscriptionPayload(subscription) {
  const value = record(subscription.toJSON?.());
  const endpoint = typeof value.endpoint === "string" ? value.endpoint : subscription.endpoint;
  const keys = record(value.keys);
  const auth = typeof keys.auth === "string" ? keys.auth : "";
  const p256dh = typeof keys.p256dh === "string" ? keys.p256dh : "";
  if (!endpoint.startsWith("https://") || auth === "" || p256dh === "")
    throw new Error("push: browser returned an invalid subscription");
  return {
    endpoint,
    expirationTime: typeof value.expirationTime === "number" ? value.expirationTime : null,
    keys: { auth, p256dh },
  };
}

export function createPushController(options = {}) {
  if (typeof options.request !== "function") throw new Error("push: request is required");
  const navigatorValue = options.navigator ?? globalThis.navigator;
  const windowValue = options.window ?? globalThis.window;
  const notification = options.Notification ?? globalThis.Notification;
  const capabilities = detectPushCapabilities({
    navigator: navigatorValue,
    window: windowValue,
    Notification: notification,
  });
  const subscribePath = options.subscribePath ?? DEFAULT_SUBSCRIBE_PATH;
  const revokePath = options.revokePath ?? subscribePath;
  let destroyed = false;
  let currentSubscription;
  let stateValue = capabilities.available
    ? state(capabilities.permission, undefined, capabilities.permission)
    : state("unsupported", capabilities.reason);

  function setState(next) {
    stateValue = next;
    options.onChange?.(stateValue);
  }

  async function refresh() {
    if (destroyed) return state("error", "push: controller is destroyed");
    if (!capabilities.available) {
      setState(state("unsupported", capabilities.reason));
      return stateValue;
    }
    if (notification.permission === "denied") {
      setState(state("denied", "push notifications are blocked in browser settings", "denied"));
      return stateValue;
    }
    setState(state("reload", undefined, notification.permission));
    try {
      const registration = await navigatorValue.serviceWorker.ready;
      const manager = registration?.pushManager;
      if (!manager) throw new Error("push notifications are unavailable in this browser");
      currentSubscription = (await manager.getSubscription?.()) ?? undefined;
      setState(
        currentSubscription === undefined
          ? state(notification.permission, undefined, notification.permission)
          : state("subscribed", undefined, "granted"),
      );
    } catch (error) {
      setState(state("error", `push: ${errorText(error)}`, notification.permission));
    }
    return stateValue;
  }

  async function enable() {
    if (destroyed) return { ok: false, reason: "push: controller is destroyed" };
    if (!capabilities.available) {
      setState(state("unsupported", capabilities.reason));
      return { ok: false, reason: capabilities.reason };
    }
    if (notification.permission === "denied") {
      setState(state("denied", "push notifications are blocked in browser settings", "denied"));
      return { ok: false, reason: "push notifications are blocked in browser settings" };
    }
    setState(state("enabling", undefined, notification.permission));
    try {
      const permission = await notification.requestPermission();
      if (permission !== "granted") {
        setState(state("denied", "push notifications remain off", permission));
        return { ok: false, reason: "push notifications remain off" };
      }
      const registration = await navigatorValue.serviceWorker.ready;
      const manager = registration?.pushManager;
      if (!manager) throw new Error("push notifications are unavailable in this browser");
      const snapshot = options.vapidPublicKey ? {} : record(await options.request("api/snapshot"));
      const vapidPublicKey = options.vapidPublicKey ?? snapshot.vapidPublicKey;
      const applicationServerKey = base64UrlBytes(vapidPublicKey);
      currentSubscription = (await manager.getSubscription?.()) ?? undefined;
      if (currentSubscription === undefined) {
        currentSubscription = await manager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });
      }
      const payload = subscriptionPayload(currentSubscription);
      const response = await options.request(subscribePath, { method: "POST", body: payload });
      if (record(response).ok === false)
        throw new Error(
          typeof record(response).error === "string"
            ? record(response).error
            : "push subscription was not accepted",
        );
      setState(state("subscribed", undefined, "granted"));
      return { ok: true, subscription: payload };
    } catch (error) {
      const reason = `push: ${errorText(error)}`;
      setState(state("error", reason, "granted"));
      return { ok: false, reason };
    }
  }

  async function disable() {
    if (destroyed) return { ok: false, reason: "push: controller is destroyed" };
    setState(state("disabling", undefined, notification?.permission));
    try {
      if (currentSubscription === undefined) {
        const registration = await navigatorValue?.serviceWorker?.ready;
        const manager = registration?.pushManager;
        currentSubscription = (await manager?.getSubscription?.()) ?? undefined;
      }
      if (currentSubscription === undefined) {
        setState(
          state(
            "granted",
            "no push subscription is registered on this device",
            notification?.permission,
          ),
        );
        return { ok: true, local: true };
      }
      const payload = subscriptionPayload(currentSubscription);
      const response = await options.request(revokePath, {
        method: "DELETE",
        body: { endpoint: payload.endpoint },
      });
      if (record(response).ok === false)
        throw new Error(
          typeof record(response).error === "string"
            ? record(response).error
            : "push subscription revocation was not accepted",
        );
      const removed = await currentSubscription.unsubscribe();
      if (removed === false)
        throw new Error("server revoked push, but browser could not unsubscribe");
      currentSubscription = undefined;
      setState(state("granted", "push is disabled on this device", notification?.permission));
      return { ok: true, local: true };
    } catch (error) {
      const reason = `push: could not disable notifications: ${errorText(error)}`;
      setState(state("error", reason));
      return { ok: false, reason };
    }
  }

  return {
    getStatus: () => stateValue,
    refresh,
    enable,
    disable,
    destroy: () => {
      destroyed = true;
      currentSubscription = undefined;
      stateValue = state("granted", "push controller is stopped", notification?.permission);
    },
  };
}
