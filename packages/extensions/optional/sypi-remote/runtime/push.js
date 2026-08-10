import webpush from "web-push";
const DEDUPE_WINDOW_MS = 5_000;
const MAX_TITLE_LENGTH = 80;
const MAX_BODY_LENGTH = 180;
const MAX_GROUP_PART_LENGTH = 32;
const graphemeSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
const DEFAULT_PATH = "./#work";
const DEFAULT_TITLES = {
    completion: "SyPi finished",
    approval: "SyPi needs approval",
    error: "SyPi encountered an error",
};
const DEFAULT_BODIES = {
    completion: "An agent finished a task",
    approval: "An agent needs your approval",
    error: "An agent encountered an error",
};
function compact(value) {
    return value
        .replace(/\p{Cc}/gu, "")
        .replace(/\s+/gu, " ")
        .trim();
}
function truncateGraphemes(value, limit) {
    let truncated = "";
    let count = 0;
    for (const { segment } of graphemeSegmenter.segment(value)) {
        if (count === limit)
            break;
        truncated += segment;
        count++;
    }
    return truncated;
}
function safeBody(value, fallback, limit = MAX_BODY_LENGTH) {
    if (typeof value !== "string")
        return fallback;
    let body = compact(value);
    if (body === "")
        return fallback;
    body = body
        .replace(/\b(authorization|bearer|password|passphrase|secret|token|api[_ -]?key|private key)\s*[:=]\s*\S+/giu, "$1: [redacted]")
        .replace(/\bhttps?:\/\/\S+/giu, "[link]")
        .replace(/(?:\/Users\/|\/home\/|\/private\/|[A-Za-z]:\\)[^\s"'`]+/gu, "[path]");
    return body === "" ? fallback : truncateGraphemes(body, limit);
}
function safeLabel(value, fallback, limit = MAX_GROUP_PART_LENGTH) {
    const label = truncateGraphemes(compact(typeof value === "string" ? value : ""), limit)
        .toLocaleLowerCase()
        .replace(/[^a-z0-9._-]+/gu, "-")
        .replace(/^-+|-+$/gu, "");
    return label === "" ? fallback : label;
}
function inferredAgent(title) {
    const match = title?.match(/^(.+?)\s+needs?\s+you$/iu);
    return match?.[1];
}
function categoryFor(message) {
    if (message.category === "completion" ||
        message.category === "approval" ||
        message.category === "error")
        return message.category;
    const hint = `${message.title ?? ""} ${message.tag ?? ""}`.toLocaleLowerCase();
    if (/approval|permission|needs? you|confirm|allow|input/iu.test(hint))
        return "approval";
    if (/error|failed|failure|blocked|unable/iu.test(hint))
        return "error";
    return "completion";
}
function internalPath(value) {
    if (typeof value !== "string" || value.trim() === "")
        return DEFAULT_PATH;
    const path = value.trim();
    if (!path.startsWith("#") && !path.startsWith("./#"))
        return DEFAULT_PATH;
    const hash = path.startsWith("#") ? path.slice(1) : path.slice(3);
    if (!/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/iu.test(hash))
        return DEFAULT_PATH;
    return path.startsWith("#") ? `./${path}` : path;
}
export function normalizePushMessage(message) {
    const category = categoryFor(message);
    const agent = safeLabel(message.agentId ?? message.agentName ?? inferredAgent(message.title), "all");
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
    #store;
    #keys;
    #now;
    #recent = new Map();
    constructor(store, options = {}) {
        this.#store = store;
        this.#now = options.now ?? Date.now;
        const existing = store.vapidKeys();
        this.#keys = existing ?? webpush.generateVAPIDKeys();
        if (existing === undefined)
            store.saveVapidKeys(this.#keys);
        webpush.setVapidDetails("mailto:notifications@synthryn.dev", this.#keys.publicKey, this.#keys.privateKey);
    }
    publicKey() {
        return this.#keys.publicKey;
    }
    subscribe(subscription) {
        this.#store.saveSubscription(subscription);
    }
    async send(message) {
        const subscriptions = this.#store.subscriptions();
        if (subscriptions.length === 0)
            return;
        const payload = normalizePushMessage(message);
        const now = this.#now();
        const dedupeKey = `${payload.tag}:${payload.title}:${payload.body}`;
        const previous = this.#recent.get(dedupeKey);
        if (previous !== undefined && now - previous < DEDUPE_WINDOW_MS)
            return;
        this.#recent.set(dedupeKey, now);
        for (const [key, timestamp] of this.#recent) {
            if (now - timestamp >= DEDUPE_WINDOW_MS)
                this.#recent.delete(key);
        }
        await Promise.all(subscriptions.map(async (subscription) => {
            try {
                await webpush.sendNotification({
                    endpoint: subscription.endpoint,
                    expirationTime: subscription.expirationTime,
                    keys: subscription.keys,
                }, JSON.stringify(payload), { TTL: 300, urgency: payload.category === "completion" ? "normal" : "high" });
            }
            catch (error) {
                const status = typeof error === "object" && error !== null && "statusCode" in error
                    ? error.statusCode
                    : undefined;
                if (status === 404 || status === 410)
                    this.#store.removeSubscription(subscription.endpoint);
            }
        }));
    }
}
