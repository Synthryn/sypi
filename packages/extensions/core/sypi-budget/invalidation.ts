/**
 * Prefix-invalidation catalogue.
 *
 * The cached prefix is not sealed. Compaction is the only rewrite the product
 * currently announces, and it is neither the most frequent nor the most
 * expensive one — a mid-session MCP connect rewrites strictly more than a
 * compaction does, and says nothing.
 *
 * Cost follows from prefix-match semantics: providers assemble the cached
 * prefix as tools, then system, then messages, and a change to one segment
 * invalidates that segment and every segment after it. So a tool-list change
 * costs the whole prefix while a message change costs only the conversation.
 * Every entry below states which segment it mutates and whether the rewrite
 * lands now or is deferred to the next reload; `rewriteTokens` derives the
 * token cost from live segment sizes rather than a guessed constant.
 */

/** Cached-prefix segments, in the order a provider assembles them. */
export type PrefixSegment = "tools" | "system" | "messages";

export const SEGMENT_ORDER: readonly PrefixSegment[] = ["tools", "system", "messages"];

/** Measured size of each segment of the live prefix, in tokens. */
export type SegmentSizes = Readonly<Record<PrefixSegment, number>>;

export type InvalidationId =
  | "mcp-server-added"
  | "mcp-server-reconnected"
  | "mcp-server-removed"
  | "dynamic-tool-registered"
  | "reload"
  | "profile-change"
  | "model-change"
  | "context-file-change"
  | "prefix-volatility"
  | "compaction"
  | "ttl-expiry"
  | "breakpoint-lookback-exceeded"
  | "below-cache-minimum";

/** When the rewrite is actually paid. */
export type InvalidationTiming =
  /** The next request after the event pays it. */
  | "immediate"
  /** Nothing is paid now; the cost lands on the next reload. */
  | "deferred-to-reload"
  /** Recurs on a schedule with no user action at all. */
  | "recurring"
  /** Nothing is invalidated because nothing was ever cached. */
  | "never-cached";

export interface InvalidationEvent {
  readonly id: InvalidationId;
  /** Lowercase, no terminal period — rendered directly into receipts. */
  readonly label: string;
  /** What the user or the runtime did. */
  readonly trigger: string;
  /**
   * Earliest segment whose bytes change. `undefined` means no segment changes
   * at the moment of the event — see `timing` for when the cost lands.
   */
  readonly segment: PrefixSegment | undefined;
  readonly timing: InvalidationTiming;
  /** Announced to the user by the product today. */
  readonly announcedToday: boolean;
  /** How to avoid or shrink the rewrite, or why it cannot be avoided. */
  readonly mitigation: string;
}

/**
 * Every known way the prefix changes. Ordered by segment depth, so the most
 * expensive class of event reads first.
 */
export const INVALIDATION_EVENTS: readonly InvalidationEvent[] = [
  {
    id: "mcp-server-added",
    label: "mcp server added",
    trigger: "adding a server from the mcp board connects it and registers its tool schemas live",
    segment: "tools",
    timing: "immediate",
    announcedToday: false,
    mitigation:
      "batch server changes before a session starts; providers exposing deferred tool loading can surface a tool mid-conversation without a rewrite",
  },
  {
    id: "mcp-server-reconnected",
    label: "mcp server reconnected",
    trigger:
      "reconnecting a server re-lists its tools, and the new listing need not be byte-identical",
    segment: "tools",
    timing: "immediate",
    announcedToday: false,
    mitigation:
      "serialize the tool list in a canonical order so an identical tool set reconnects to identical bytes",
  },
  {
    id: "dynamic-tool-registered",
    label: "tool registered mid-session",
    trigger: "an extension calls the host's tool-registration api after the session started",
    segment: "tools",
    timing: "immediate",
    announcedToday: false,
    mitigation: "register at session start, where the cost is already being paid",
  },
  {
    id: "reload",
    label: "reload",
    trigger: "reload re-registers extensions, skills, prompts, and context files",
    segment: "tools",
    timing: "immediate",
    announcedToday: false,
    mitigation:
      "unavoidable by design; the cost is worth naming because reload currently reports only what it reloaded",
  },
  {
    id: "profile-change",
    label: "profile change",
    trigger: "switching profiles changes the prompt, the tool set, and often the model at once",
    segment: "tools",
    timing: "immediate",
    announcedToday: false,
    mitigation:
      "unavoidable; a profile whose mcp servers differ also forces a reload, so the rewrite is paid twice unless the switch happens at session start",
  },
  {
    id: "model-change",
    label: "model change",
    trigger: "the model changed, and cache entries are scoped per model",
    segment: "tools",
    timing: "immediate",
    announcedToday: false,
    mitigation:
      "no mitigation — switching back does not necessarily hit, because the abandoned entry expires on its own ttl while unused",
  },
  {
    id: "mcp-server-removed",
    label: "mcp server removed",
    trigger:
      "removing a server disconnects it, but its already-registered tools stay on the model's surface",
    segment: undefined,
    timing: "deferred-to-reload",
    announcedToday: false,
    mitigation:
      "the prefix does not shrink until a reload, because the host exposes no unregister seam; removing a server to save tokens saves nothing this session",
  },
  {
    id: "context-file-change",
    label: "context file changed",
    trigger: "an edited agent instruction file is re-read on the next reload",
    segment: "system",
    timing: "deferred-to-reload",
    announcedToday: false,
    mitigation: "edit instruction files between sessions rather than during one",
  },
  {
    id: "prefix-volatility",
    label: "volatile content in the prefix",
    trigger:
      "an interpolated date, clock time, session id, or unsorted map changes the prefix bytes with no user action",
    segment: "system",
    timing: "recurring",
    announcedToday: false,
    mitigation:
      "move the volatile value behind the last cache breakpoint; the cacheaudit domain already detects this class",
  },
  {
    id: "compaction",
    label: "compaction",
    trigger: "the conversation was summarized, replacing the message history",
    segment: "messages",
    timing: "immediate",
    announcedToday: true,
    mitigation:
      "the deliberate one — tools and system survive, and the release valve is worth the message rewrite",
  },
  {
    id: "breakpoint-lookback-exceeded",
    label: "cache breakpoint out of range",
    trigger: "one turn appended more blocks than the provider's breakpoint lookback window",
    segment: "messages",
    timing: "immediate",
    announcedToday: false,
    mitigation:
      "place an intermediate breakpoint inside long tool-heavy turns so the next request finds the previous entry",
  },
  {
    id: "ttl-expiry",
    label: "cache expired",
    trigger: "nothing changed; the entry outlived its time to live while the session was idle",
    segment: "tools",
    timing: "recurring",
    announcedToday: false,
    mitigation:
      "a longer time to live trades a higher write multiplier for surviving idle gaps, and only pays back over more reads",
  },
  {
    id: "below-cache-minimum",
    label: "prefix below the cache minimum",
    trigger: "the assembled prefix is shorter than the model's minimum cacheable length",
    segment: undefined,
    timing: "never-cached",
    announcedToday: false,
    mitigation:
      "nothing is invalidated because nothing cached; the write is silently skipped and every turn pays full input price",
  },
];

const EVENTS_BY_ID = new Map<InvalidationId, InvalidationEvent>(
  INVALIDATION_EVENTS.map((event) => [event.id, event]),
);

export function invalidationEvent(id: InvalidationId): InvalidationEvent {
  const event = EVENTS_BY_ID.get(id);
  if (event === undefined) throw new Error(`unknown prefix-invalidation event: ${id}`);
  return event;
}

/**
 * Tokens rewritten by an event: the mutated segment plus every segment after
 * it, because a prefix match cannot survive a change earlier in the sequence.
 * Events that mutate nothing at the time they fire cost zero now.
 */
export function rewriteTokens(event: InvalidationEvent, sizes: SegmentSizes): number {
  if (event.segment === undefined) return 0;
  const from = SEGMENT_ORDER.indexOf(event.segment);
  let total = 0;
  for (let i = from; i < SEGMENT_ORDER.length; i += 1) {
    const segment = SEGMENT_ORDER[i];
    if (segment !== undefined) total += sizes[segment];
  }
  return total;
}

/** Price multipliers relative to the model's base input rate. */
export interface CacheMultipliers {
  /** Reading a cached token instead of paying full input. */
  readonly read: number;
  /** Writing a token into the cache. */
  readonly write: number;
}

/** Anthropic's published multipliers for the default five-minute retention. */
export const DEFAULT_CACHE_MULTIPLIERS: CacheMultipliers = { read: 0.1, write: 1.25 };

/** Longer retention survives idle gaps but doubles the write. */
export const LONG_CACHE_MULTIPLIERS: CacheMultipliers = { read: 0.1, write: 2 };

/**
 * Dollar premium of a rewrite: the gap between re-writing those tokens and
 * having read them from cache. The read price is not a loss — it would have
 * been paid either way — so charging the full write price overstates the event.
 */
export function rewritePremiumUsd(
  tokens: number,
  inputUsdPerMillion: number,
  multipliers: CacheMultipliers = DEFAULT_CACHE_MULTIPLIERS,
): number {
  const premium = Math.max(multipliers.write - multipliers.read, 0);
  return (tokens * inputUsdPerMillion * premium) / 1_000_000;
}

export interface InvalidationReceipt {
  readonly event: InvalidationEvent;
  readonly tokens: number;
  /** Undefined when the model's input rate is unknown or the turn is unmetered. */
  readonly usd: number | undefined;
}

export function priceInvalidation(
  id: InvalidationId,
  sizes: SegmentSizes,
  inputUsdPerMillion: number | undefined,
  multipliers: CacheMultipliers = DEFAULT_CACHE_MULTIPLIERS,
): InvalidationReceipt {
  const event = invalidationEvent(id);
  const tokens = rewriteTokens(event, sizes);
  const usd =
    inputUsdPerMillion === undefined || inputUsdPerMillion <= 0
      ? undefined
      : rewritePremiumUsd(tokens, inputUsdPerMillion, multipliers);
  return { event, tokens, usd };
}

function compactTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
}

/** One-line user-facing receipt: what happened, what it cost, what to do. */
export function formatInvalidationReceipt(
  receipt: InvalidationReceipt,
  qualifier?: string,
): string {
  const { event, tokens, usd } = receipt;
  const label = qualifier === undefined ? event.label : `${event.label} (${qualifier})`;
  if (event.timing === "deferred-to-reload") {
    return `cache: ${label} - prefix unchanged until the next reload`;
  }
  if (event.timing === "never-cached") {
    return `cache: ${label} - nothing cached, every turn pays full input`;
  }
  const price = usd === undefined ? "" : `, about $${usd.toFixed(4)}`;
  return `cache: ${label} - rewrote ${compactTokens(tokens)} tokens${price}`;
}
