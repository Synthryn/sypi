import webpush from "web-push";
import type { RemoteStore, StoredPushSubscription, VapidKeys } from "./store.ts";

export interface PushMessage {
  readonly title: string;
  readonly body: string;
  readonly path?: string;
  readonly tag?: string;
}

export class PushService {
  readonly #store: RemoteStore;
  readonly #keys: VapidKeys;

  constructor(store: RemoteStore) {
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

  publicKey(): string {
    return this.#keys.publicKey;
  }

  subscribe(subscription: StoredPushSubscription): void {
    this.#store.saveSubscription(subscription);
  }

  async send(message: PushMessage): Promise<void> {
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
              ? (error as { readonly statusCode?: unknown }).statusCode
              : undefined;
          if (status === 404 || status === 410)
            this.#store.removeSubscription(subscription.endpoint);
        }
      }),
    );
  }
}
