import webpush from "web-push";
export class PushService {
  #store;
  #keys;
  constructor(store) {
    this.#store = store;
    const existing = store.vapidKeys();
    this.#keys = existing ?? webpush.generateVAPIDKeys();
    if (existing === undefined) store.saveVapidKeys(this.#keys);
    webpush.setVapidDetails(
      "mailto:notifications@synthryn.dev",
      this.#keys.publicKey,
      this.#keys.privateKey,
    );
  }
  publicKey() {
    return this.#keys.publicKey;
  }
  subscribe(subscription) {
    this.#store.saveSubscription(subscription);
  }
  async send(message) {
    await Promise.all(
      this.#store.subscriptions().map(async (subscription) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: subscription.endpoint,
              expirationTime: subscription.expirationTime,
              keys: subscription.keys,
            },
            JSON.stringify(message),
            { TTL: 300, urgency: "high" },
          );
        } catch (error) {
          const status =
            typeof error === "object" && error !== null && "statusCode" in error
              ? error.statusCode
              : undefined;
          if (status === 404 || status === 410)
            this.#store.removeSubscription(subscription.endpoint);
        }
      }),
    );
  }
}
