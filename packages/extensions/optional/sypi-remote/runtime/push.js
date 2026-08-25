import webpush from "web-push";
export const MAX_SUBSCRIPTIONS_PER_DEVICE = 4;
export const MAX_SUBSCRIPTIONS_TOTAL = 64;
const MAX_SEND_ATTEMPTS = 2;
const DEFAULT_TITLES = {
  completion: "SyPi finished",
  approval: "SyPi needs approval",
  error: "SyPi encountered an error",
  info: "SyPi has an update",
};
const DEFAULT_BODIES = {
  completion: "An agent finished a task",
  approval: "An agent needs your approval",
  error: "An agent encountered an error",
  info: "An agent has an update",
};
function categoryFor(message) {
  if (
    message.category === "completion" ||
    message.category === "approval" ||
    message.category === "error" ||
    message.category === "info"
  )
    return message.category;
  const hint =
    `${message.title ?? ""} ${message.tag ?? ""} ${message.body ?? ""}`.toLocaleLowerCase();
  if (/approval|permission|needs? you|confirm|allow|input/iu.test(hint)) return "approval";
  if (/error|failed|failure|blocked|unable/iu.test(hint)) return "error";
  if (/info|update|notice/iu.test(hint)) return "info";
  return "completion";
}
export function normalizePushMessage(message) {
  const category = categoryFor(message);
  return {
    title: DEFAULT_TITLES[category],
    body: DEFAULT_BODIES[category],
    category,
    quiet: message.quiet === true,
  };
}
export class PushService {
  #store;
  #keys;
  #now;
  #subscriptionOrder = new Map();
  #nextSubscriptionOrder = 0;
  constructor(store, options = {}) {
    this.#store = store;
    this.#now = options.now ?? Date.now;
    const existing = store.vapidKeys();
    this.#keys = existing ?? webpush.generateVAPIDKeys();
    if (existing === undefined) store.saveVapidKeys(this.#keys);
    webpush.setVapidDetails(
      "mailto:notifications@synthryn.dev",
      this.#keys.publicKey,
      this.#keys.privateKey,
    );
    for (const subscription of store.subscriptions())
      this.#rememberSubscription(subscription.endpoint);
  }
  publicKey() {
    return this.#keys.publicKey;
  }
  subscribe(subscription) {
    if (!subscription.endpoint.startsWith("https://"))
      throw new Error("push subscription endpoint must use HTTPS");
    if (subscription.expirationTime !== null && subscription.expirationTime <= this.#now()) {
      this.unsubscribe(subscription.endpoint);
      return;
    }
    this.#touchSubscription(subscription.endpoint);
    this.#store.saveSubscription(subscription);
    this.#trimSubscriptions(subscription.endpoint, subscription.deviceId);
  }
  unsubscribe(endpoint, deviceId) {
    const owner = this.#store.subscriptions().find((row) => row.endpoint === endpoint)?.deviceId;
    if (deviceId !== undefined && owner !== undefined && owner !== deviceId) return;
    this.#subscriptionOrder.delete(endpoint);
    this.#store.removeSubscription(endpoint);
  }
  revokeDevice(deviceId) {
    for (const subscription of this.#store.subscriptions()) {
      if (subscription.deviceId === deviceId) this.#subscriptionOrder.delete(subscription.endpoint);
    }
    this.#store.revokeDevice(deviceId);
  }
  async send(message) {
    const now = this.#now();
    const subscriptions = this.#activeSubscriptions(now);
    if (subscriptions.length === 0) return;
    const payload = normalizePushMessage(message);
    await Promise.all(
      subscriptions.map(async (subscription) => {
        return this.#sendSubscription(subscription, JSON.stringify(payload), {
          TTL: 300,
          urgency: payload.category === "completion" ? "normal" : "high",
        });
      }),
    );
  }
  #activeSubscriptions(now) {
    const active = [];
    for (const subscription of this.#store.subscriptions()) {
      if (subscription.expirationTime !== null && subscription.expirationTime <= now) {
        this.unsubscribe(subscription.endpoint);
      } else {
        active.push(subscription);
      }
    }
    const overflow = active.length - MAX_SUBSCRIPTIONS_TOTAL;
    for (const row of this.#oldest(active).slice(0, Math.max(0, overflow)))
      this.unsubscribe(row.endpoint);
    return overflow > 0 ? this.#newest(active).slice(0, MAX_SUBSCRIPTIONS_TOTAL) : active;
  }
  #trimSubscriptions(endpoint, deviceId) {
    // RemoteStore has no timestamp; persisted row order is the stable fallback, and touched rows are newest.
    const rows = this.#store.subscriptions();
    const deviceRows = rows
      .filter((row) => row.deviceId === deviceId && row.endpoint !== endpoint)
      .toSorted((left, right) => this.#orderOf(left.endpoint) - this.#orderOf(right.endpoint));
    for (const row of deviceRows.slice(
      0,
      Math.max(0, deviceRows.length + 1 - MAX_SUBSCRIPTIONS_PER_DEVICE),
    ))
      this.unsubscribe(row.endpoint);
    const remaining = this.#store
      .subscriptions()
      .filter((row) => row.endpoint !== endpoint)
      .toSorted((left, right) => this.#orderOf(left.endpoint) - this.#orderOf(right.endpoint));
    for (const row of remaining.slice(
      0,
      Math.max(0, remaining.length + 1 - MAX_SUBSCRIPTIONS_TOTAL),
    ))
      this.unsubscribe(row.endpoint);
  }
  async #sendSubscription(subscription, payload, options) {
    for (let attempt = 0; attempt < MAX_SEND_ATTEMPTS; attempt++) {
      try {
        await webpush.sendNotification(
          {
            endpoint: subscription.endpoint,
            expirationTime: subscription.expirationTime,
            keys: subscription.keys,
          },
          payload,
          options,
        );
        return true;
      } catch (error) {
        const status =
          typeof error === "object" && error !== null && "statusCode" in error
            ? error.statusCode
            : undefined;
        if (status === 404 || status === 410) {
          this.unsubscribe(subscription.endpoint);
          return false;
        }
        const retryable = status === undefined;
        if (!retryable || attempt + 1 >= MAX_SEND_ATTEMPTS) return false;
      }
    }
    return false;
  }
  #rememberSubscription(endpoint) {
    if (this.#subscriptionOrder.has(endpoint)) return;
    this.#touchSubscription(endpoint);
  }
  #touchSubscription(endpoint) {
    this.#subscriptionOrder.set(endpoint, this.#nextSubscriptionOrder);
    this.#nextSubscriptionOrder += 1;
  }
  #orderOf(endpoint) {
    this.#rememberSubscription(endpoint);
    return this.#subscriptionOrder.get(endpoint) ?? 0;
  }
  #oldest(rows) {
    return rows.toSorted(
      (left, right) => this.#orderOf(left.endpoint) - this.#orderOf(right.endpoint),
    );
  }
  #newest(rows) {
    return this.#oldest(rows).toReversed();
  }
}
