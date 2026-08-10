import webpush from "web-push";
import type { RemoteStore, StoredPushSubscription, VapidKeys } from "./store.ts";

export type PushCategory = "completion" | "approval" | "error";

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
  return {
    title: safeBody(message.title, DEFAULT_TITLES[category], MAX_TITLE_LENGTH),
    body: safeBody(message.body, DEFAULT_BODIES[category]),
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
  }

  publicKey(): string {
    return this.#keys.publicKey;
  }

  subscribe(subscription: StoredPushSubscription): void {
    this.#store.saveSubscription(subscription);
  }

  async send(message: PushMessage): Promise<void> {
    const subscriptions = this.#store.subscriptions();
    if (subscriptions.length === 0) return;
    const payload = normalizePushMessage(message);
    const now = this.#now();
    const dedupeKey = `${payload.tag}:${payload.title}:${payload.body}`;
    const previous = this.#recent.get(dedupeKey);
    if (previous !== undefined && now - previous < DEDUPE_WINDOW_MS) return;
    this.#recent.set(dedupeKey, now);
    for (const [key, timestamp] of this.#recent) {
      if (now - timestamp >= DEDUPE_WINDOW_MS) this.#recent.delete(key);
    }
    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: subscription.endpoint,
              expirationTime: subscription.expirationTime,
              keys: subscription.keys,
            },
            JSON.stringify(payload),
            { TTL: 300, urgency: payload.category === "completion" ? "normal" : "high" },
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
