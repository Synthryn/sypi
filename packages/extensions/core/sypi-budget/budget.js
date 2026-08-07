/**
 * Injection-time budgeting.
 *
 * Two budgets, and they are not the same shape.
 *
 * The PREFIX budget is spent once, at session start. Sources declare a cost and
 * a value, get ranked, and fill the budget; what does not fit is never injected.
 * It is never enforced by evicting content later, because eviction changes the
 * cached prefix and makes every subsequent turn a cache miss — the saving is
 * paid back several times over at the next request.
 *
 * The CONVERSATION budget is cumulative over the live window, not a per-turn
 * append cap. A per-turn cap bounds the growth RATE; it does not bound the
 * spend, because every prior tool result and memory block is re-sent in full on
 * every later request until compaction releases it. `ConversationLedger` tracks
 * what is resident, so a small append is refused when the window is already
 * full even though the same append would pass any per-turn cap.
 *
 * Admission spends `worstCase`, never the point estimate, so the cap holds at
 * the estimator's stated error bound rather than at its average accuracy.
 */
/**
 * A token count as this domain shows it: exact below a thousand, else "k" with
 * one decimal until five figures. Every surface in the package formats through
 * this, so the report, the cache verdict and the invalidation receipt cannot
 * quote the same number three different ways.
 */
export function compactTokens(tokens) {
  if (tokens < 1000) return String(tokens);
  return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
}
/**
 * Value per worst-case token. Ranking on density rather than raw value is what
 * lets a cheap moderately-valuable source outrank an expensive one.
 */
export function valueDensity(source) {
  return source.worstCase <= 0 ? Number.POSITIVE_INFINITY : source.value / source.worstCase;
}
function rank(sources) {
  return [...sources].toSorted((a, b) => {
    const byDensity = valueDensity(b) - valueDensity(a);
    if (byDensity !== 0) return byDensity;
    const byValue = b.value - a.value;
    if (byValue !== 0) return byValue;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
/**
 * Rank sources and fill the budget. Greedy by value density, skipping (not
 * stopping at) a source that does not fit, so a large low-density source cannot
 * block every smaller one behind it. Deterministic: ties break on declared
 * value, then id.
 */
export function planPrefix(sources, budget) {
  const decisions = [];
  const admitted = [];
  let spent = 0;
  let estimate = 0;
  let requiredFloor = 0;
  const admit = (source, outcome, reason) => {
    decisions.push({
      sourceId: source.id,
      label: source.label,
      outcome,
      cost: source.worstCase,
      remainingBefore: budget - spent,
      reason,
    });
    admitted.push(source);
    spent += source.worstCase;
    estimate += source.estimate;
  };
  const exclude = (source, outcome, reason) => {
    decisions.push({
      sourceId: source.id,
      label: source.label,
      outcome,
      cost: source.worstCase,
      remainingBefore: budget - spent,
      reason,
    });
  };
  // Required sources first: they are the floor the budget has to clear, so
  // ranking them against optional content would be meaningless.
  for (const source of sources) {
    if (!source.required) continue;
    requiredFloor += source.worstCase;
    admit(source, "required", "required source");
  }
  for (const source of rank(sources.filter((s) => !s.required))) {
    if (source.worstCase <= 0) {
      exclude(source, "excluded-empty", "source is empty");
      continue;
    }
    if (source.value <= 0) {
      exclude(source, "excluded-no-value", "source declares no value");
      continue;
    }
    if (spent + source.worstCase > budget) {
      exclude(
        source,
        "excluded-over-budget",
        `needs ${source.worstCase} worst-case tokens, ${Math.max(budget - spent, 0)} left`,
      );
      continue;
    }
    admit(source, "admitted", `value ${source.value} at ${source.worstCase} worst-case tokens`);
  }
  return {
    budget,
    admitted,
    decisions,
    spent,
    estimate,
    requiredFloor,
    overflow: Math.max(requiredFloor - budget, 0),
  };
}
/**
 * Cumulative accounting for the live window. `resident` is what every future
 * request re-sends, which is the quantity a budget has to bound; a per-turn
 * append cap never sees it.
 */
export class ConversationLedger {
  items = new Map();
  residentTokens = 0;
  limits;
  prefixTokens;
  constructor(
    limits,
    /** Worst-case tokens the sealed prefix contributes to every request. */
    prefixTokens,
  ) {
    this.limits = limits;
    this.prefixTokens = prefixTokens;
  }
  /** Worst-case tokens currently re-sent on every request, prefix excluded. */
  resident() {
    return this.residentTokens;
  }
  /** Worst-case tokens of a whole request: sealed prefix plus everything resident. */
  requestTokens() {
    return this.prefixTokens + this.residentTokens;
  }
  /** Cumulative tokens still available before the window has to be released. */
  headroom() {
    return this.limits.limit - this.residentTokens - this.limits.reserveOutput;
  }
  /** Fraction of the cumulative budget consumed, clamped to [0, 1]. */
  pressure() {
    const usable = Math.max(this.limits.limit - this.limits.reserveOutput, 1);
    return Math.min(Math.max(this.residentTokens / usable, 0), 1);
  }
  /**
   * Would appending this item keep the CUMULATIVE budget? A per-turn cap would
   * answer yes for any small item; this answers no once the window is full.
   */
  admits(item) {
    const after = this.residentTokens + item.worstCase;
    if (after > this.limits.limit - this.limits.reserveOutput) {
      return {
        admitted: false,
        residentAfter: this.residentTokens,
        reason: `window holds ${this.residentTokens} of ${this.limits.limit} tokens, ${item.worstCase} more does not fit`,
      };
    }
    return { admitted: true, residentAfter: after };
  }
  /** Record an item as resident. Re-adding the same id replaces its cost. */
  append(item) {
    const existing = this.items.get(item.id);
    if (existing !== undefined) this.residentTokens -= existing.worstCase;
    this.items.set(item.id, item);
    this.residentTokens += item.worstCase;
  }
  /**
   * Drop items from the window — the compaction release valve. Returns the
   * worst-case tokens freed.
   */
  release(ids) {
    let freed = 0;
    for (const id of ids) {
      const item = this.items.get(id);
      if (item === undefined) continue;
      freed += item.worstCase;
      this.residentTokens -= item.worstCase;
      this.items.delete(id);
    }
    return freed;
  }
  /** Resident items, most expensive first — what compaction should release. */
  ranked() {
    return [...this.items.values()].toSorted((a, b) => b.worstCase - a.worstCase);
  }
  /**
   * Has the cumulative budget been reached? This is the question a per-turn cap
   * cannot ask: the window can be full while every individual append is tiny.
   */
  overBudget() {
    return this.residentTokens > this.limits.limit - this.limits.reserveOutput;
  }
  /**
   * The smallest set of resident items whose release brings pressure back under
   * `target`, most expensive first. This is what compaction has to free — it is
   * a plan for the release valve, not the release itself, because the valve
   * belongs to the host's own compaction and this domain does not rewrite
   * history behind it.
   */
  releasePlan(target) {
    const usable = Math.max(this.limits.limit - this.limits.reserveOutput, 0);
    const ceiling = Math.max(0, Math.min(Math.max(target, 0), 1) * usable);
    if (this.residentTokens <= ceiling) return [];
    const plan = [];
    let remaining = this.residentTokens;
    for (const item of this.ranked()) {
      if (remaining <= ceiling) break;
      plan.push(item);
      remaining -= item.worstCase;
    }
    return plan;
  }
}
