import webpush from "web-push";
import type { RemoteStore, StoredPushSubscription, VapidKeys } from "./store.ts";

export type PushCategory = "completion" | "approval" | "error";
export type PushPrivacy = "full" | "generic";

export interface PushMessage {
  readonly title?: string;
  readonly body?: string;
  readonly category?: PushCategory;
  readonly path?: string;
  readonly tag?: string;
  readonly agentId?: string;
  readonly agentName?: string;
  readonly sessionId?: string;
  readonly sessionName?: string;
  readonly quiet?: boolean;
  readonly privacy?: PushPrivacy;
}

export interface PushServiceOptions {
  readonly now?: () => number;
}

export interface NormalizedPushMessage {
  readonly title: string;
  readonly body: string;
  readonly category: PushCategory;
  readonly path: string;
  readonly tag: string;
  readonly group: string;
  readonly quiet: boolean;
}

const DEDUPE_WINDOW_MS = 5_000;
export const MAX_SUBSCRIPTIONS_PER_DEVICE = 4;
export const MAX_SUBSCRIPTIONS_TOTAL = 64;
const MAX_SEND_ATTEMPTS = 2;
const MAX_TITLE_LENGTH = 80;
const MAX_BODY_LENGTH = 180;
const MAX_GROUP_PART_LENGTH = 32;
const graphemeSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
const DEFAULT_PATH = "./#work";
const DEFAULT_TITLES: Readonly<Record<PushCategory, string>> = {
  completion: "SyPi finished",
  approval: "SyPi needs approval",
  error: "SyPi encountered an error",
};
const DEFAULT_BODIES: Readonly<Record<PushCategory, string>> = {
  completion: "An agent finished a task",
  approval: "An agent needs your approval",
  error: "An agent encountered an error",
};

function compact(value: string): string {
  return value
    .replace(/\p{Cc}/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function truncateGraphemes(value: string, limit: number): string {
  let truncated = "";
  let count = 0;
  for (const { segment } of graphemeSegmenter.segment(value)) {
    if (count === limit) break;
    truncated += segment;
    count++;
  }
  return truncated;
}

function safeBody(value: string | undefined, fallback: string, limit = MAX_BODY_LENGTH): string {
  if (typeof value !== "string") return fallback;
  let body = compact(value);
  if (body === "") return fallback;
  body = body
    .replace(
      /\b(authorization|bearer|password|passphrase|secret|token|api[_ -]?key|private key)\s*[:=]\s*\S+/giu,
      "$1: [redacted]",
    )
    .replace(/\bhttps?:\/\/\S+/giu, "[link]")
    .replace(/(?:\/Users\/|\/home\/|\/private\/|[A-Za-z]:\\)[^\s"'`]+/gu, "[path]");
  return body === "" ? fallback : truncateGraphemes(body, limit);
}

function safeLabel(
  value: string | undefined,
  fallback: string,
  limit = MAX_GROUP_PART_LENGTH,
): string {
  const label = truncateGraphemes(compact(typeof value === "string" ? value : ""), limit)
    .toLocaleLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return label === "" ? fallback : label;
}

function inferredAgent(title: string | undefined): string | undefined {
  const match = title?.match(/^(.+?)\s+needs?\s+you$/iu);
  return match?.[1];
}

function categoryFor(message: PushMessage): PushCategory {
  if (
    message.category === "completion" ||
    message.category === "approval" ||
    message.category === "error"
  )
    return message.category;
  const hint = `${message.title ?? ""} ${message.tag ?? ""}`.toLocaleLowerCase();
  if (/approval|permission|needs? you|confirm|allow|input/iu.test(hint)) return "approval";
  if (/error|failed|failure|blocked|unable/iu.test(hint)) return "error";
  return "completion";
}

function internalPath(value: string | undefined): string {
  if (typeof value !== "string" || value.trim() === "") return DEFAULT_PATH;
  const path = value.trim();
  if (!path.startsWith("#") && !path.startsWith("./#")) return DEFAULT_PATH;
  const hash = path.startsWith("#") ? path.slice(1) : path.slice(3);
  if (!/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/iu.test(hash)) return DEFAULT_PATH;
  return path.startsWith("#") ? `./${path}` : path;
}

export function normalizePushMessage(message: PushMessage): NormalizedPushMessage {
  const category = categoryFor(message);
  const agent = safeLabel(
    message.agentId ?? message.agentName ?? inferredAgent(message.title),
    "all",
  );
  const session = safeLabel(message.sessionId ?? message.sessionName, "default");
  const group = `sypi:${category}:${agent}:${session}`;
  const privateContent = message.privacy === "full";
  return {
    title: privateContent
      ? safeBody(message.title, DEFAULT_TITLES[category], MAX_TITLE_LENGTH)
      : DEFAULT_TITLES[category],
    body: privateContent
      ? safeBody(message.body, DEFAULT_BODIES[category])
      : DEFAULT_BODIES[category],
    category,
    path: internalPath(message.path),
    tag: group,
    group,
    quiet: message.quiet === true,
  };
}

export class PushService {
  readonly #store: RemoteStore;
  readonly #keys: VapidKeys;
  readonly #now: () => number;
  readonly #recent = new Map<string, number>();
  readonly #subscriptionOrder = new Map<string, number>();
  #nextSubscriptionOrder = 0;

  constructor(store: RemoteStore, options: PushServiceOptions = {}) {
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

  publicKey(): string {
    return this.#keys.publicKey;
  }

  subscribe(subscription: StoredPushSubscription): void {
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

  unsubscribe(endpoint: string, deviceId?: string): void {
    const owner = this.#store.subscriptions().find((row) => row.endpoint === endpoint)?.deviceId;
    if (deviceId !== undefined && owner !== undefined && owner !== deviceId) return;
    this.#subscriptionOrder.delete(endpoint);
    this.#store.removeSubscription(endpoint);
  }

  revokeDevice(deviceId: string): void {
    for (const subscription of this.#store.subscriptions()) {
      if (subscription.deviceId === deviceId) this.#subscriptionOrder.delete(subscription.endpoint);
    }
    this.#store.revokeDevice(deviceId);
  }

  async send(message: PushMessage): Promise<void> {
    const now = this.#now();
    const subscriptions = this.#activeSubscriptions(now);
    if (subscriptions.length === 0) return;
    const payload = normalizePushMessage(message);
    const dedupeKey = `${payload.tag}:${payload.title}:${payload.body}`;
    const previous = this.#recent.get(dedupeKey);
    if (previous !== undefined && now - previous < DEDUPE_WINDOW_MS) return;
    this.#recent.set(dedupeKey, now);
    for (const [key, timestamp] of this.#recent) {
      if (now - timestamp >= DEDUPE_WINDOW_MS) this.#recent.delete(key);
    }
    const delivered = await Promise.all(
      subscriptions.map(async (subscription) => {
        return this.#sendSubscription(subscription, JSON.stringify(payload), {
          TTL: 300,
          urgency: payload.category === "completion" ? "normal" : "high",
        });
      }),
    );
    if (delivered.every((value) => !value)) this.#recent.delete(dedupeKey);
  }

  #activeSubscriptions(now: number): readonly StoredPushSubscription[] {
    const active: StoredPushSubscription[] = [];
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

  #trimSubscriptions(endpoint: string, deviceId: string): void {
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

  async #sendSubscription(
    subscription: StoredPushSubscription,
    payload: string,
    options: { readonly TTL: number; readonly urgency: "normal" | "high" },
  ): Promise<boolean> {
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
            ? (error as { readonly statusCode?: unknown }).statusCode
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

  #rememberSubscription(endpoint: string): void {
    if (this.#subscriptionOrder.has(endpoint)) return;
    this.#touchSubscription(endpoint);
  }

  #touchSubscription(endpoint: string): void {
    this.#subscriptionOrder.set(endpoint, this.#nextSubscriptionOrder);
    this.#nextSubscriptionOrder += 1;
  }

  #orderOf(endpoint: string): number {
    this.#rememberSubscription(endpoint);
    return this.#subscriptionOrder.get(endpoint) ?? 0;
  }

  #oldest(rows: readonly StoredPushSubscription[]): readonly StoredPushSubscription[] {
    return rows.toSorted(
      (left, right) => this.#orderOf(left.endpoint) - this.#orderOf(right.endpoint),
    );
  }

  #newest(rows: readonly StoredPushSubscription[]): readonly StoredPushSubscription[] {
    return this.#oldest(rows).toReversed();
  }
}
