/**
 * Cache breakpoints, and whether a budget boundary can sit on one.
 *
 * A budget boundary is only worth drawing where the provider will actually seal
 * the prefix, because a boundary the cache does not know about saves nothing and
 * a breakpoint no budget respects is spent for nothing. So this module models
 * where the markers really land rather than where a design would like them to.
 *
 * Measured against the live request builder, not assumed. Anthropic-shaped
 * requests carry a marker on the last system block, one on the last tool
 * definition, and one on the last message block. Under subscription OAuth the
 * system array is two blocks — the required first-party identity block and the
 * product's own prompt — and BOTH carry a marker, so the OAuth path spends four
 * of the four the provider allows and has none left. The plain-key path spends
 * three and has one spare. Any design that assumes a free breakpoint has to say
 * which path it is talking about.
 *
 * Three ways the count falls further: a provider that rejects `cache_control` on
 * tool definitions drops that marker, a request with no tools never places it,
 * and disabled retention places none at all. The last case is the documented
 * uncached path — nothing is invalidated because nothing is cached, and every
 * turn pays full input price, which a budget has to plan for separately rather
 * than treat as a degraded cache.
 */
import type { PrefixSegment } from "./invalidation.ts";

/** Provider ceiling on `cache_control` markers per request. */
export const DEFAULT_BREAKPOINT_LIMIT = 4;

/** What the live request looks like, as far as breakpoint placement cares. */
export interface RequestShape {
  /**
   * Subscription OAuth, which prepends the provider's required first-party
   * identity block to the system array as a separately marked block.
   */
  readonly oauthIdentity: boolean;
  /** The request carries tool definitions to mark. */
  readonly hasTools: boolean;
  /** The provider accepts `cache_control` on tool definitions. */
  readonly toolsCacheable: boolean;
  /** The request carries conversation messages to mark. */
  readonly hasMessages: boolean;
  /** Prompt caching is enabled at all. False places no markers whatsoever. */
  readonly caching: boolean;
}

export type BreakpointId = "tools-end" | "system-identity" | "system-end" | "conversation-end";

export interface PlacedBreakpoint {
  readonly id: BreakpointId;
  /** Lowercase, no terminal period — rendered straight into a board row. */
  readonly label: string;
  /** The segment this marker seals. */
  readonly segment: PrefixSegment;
  /**
   * True when the marker seals the whole segment. The OAuth identity marker
   * seals only the block before the product's own prompt, so it does not.
   */
  readonly sealsSegment: boolean;
}

/** How a budget segment lines up with the markers actually placed. */
export interface SegmentAlignment {
  readonly segment: PrefixSegment;
  /** The marker sealing this segment, or undefined when nothing seals it. */
  readonly breakpoint: BreakpointId | undefined;
  readonly reason: string;
}

export interface BreakpointPlan {
  readonly placed: readonly PlacedBreakpoint[];
  readonly limit: number;
  /** Markers still available. Zero means a new boundary must displace one. */
  readonly free: number;
  /** True when nothing is cached at all — see {@link RequestShape.caching}. */
  readonly uncached: boolean;
  readonly alignment: readonly SegmentAlignment[];
}

/**
 * Markers the provider will place for this request shape, in the order the
 * prefix is assembled. Order matters: a marker only helps the segments before
 * it, so the list doubles as the sealed-prefix boundary list.
 */
export function placeBreakpoints(shape: RequestShape): readonly PlacedBreakpoint[] {
  if (!shape.caching) return [];
  const placed: PlacedBreakpoint[] = [];
  if (shape.hasTools && shape.toolsCacheable) {
    placed.push({
      id: "tools-end",
      label: "last tool definition",
      segment: "tools",
      sealsSegment: true,
    });
  }
  if (shape.oauthIdentity) {
    placed.push({
      id: "system-identity",
      label: "provider identity block",
      segment: "system",
      sealsSegment: false,
    });
  }
  placed.push({
    id: "system-end",
    label: "last system block",
    segment: "system",
    sealsSegment: true,
  });
  if (shape.hasMessages) {
    placed.push({
      id: "conversation-end",
      label: "last message block",
      segment: "messages",
      sealsSegment: true,
    });
  }
  return placed;
}

/**
 * Which marker seals each budget segment. A segment with no sealing marker is
 * re-sent uncached on every turn no matter how the budget is drawn, which is the
 * finding a boundary design has to start from.
 */
export function alignSegments(
  placed: readonly PlacedBreakpoint[],
  shape: RequestShape,
): readonly SegmentAlignment[] {
  const sealed = new Map<PrefixSegment, BreakpointId>();
  for (const point of placed) {
    if (point.sealsSegment) sealed.set(point.segment, point.id);
  }
  const reasons: Readonly<Record<PrefixSegment, string>> = {
    tools: shape.hasTools
      ? "the provider rejects cache markers on tool definitions, so the schemas are re-sent every turn"
      : "the request carries no tools",
    system: "prompt caching is off, so no marker is placed anywhere",
    messages: "the request carries no messages yet",
  };
  return (["tools", "system", "messages"] as const).map((segment) => {
    const breakpoint = sealed.get(segment);
    return breakpoint === undefined
      ? { segment, breakpoint: undefined, reason: reasons[segment] }
      : {
          segment,
          breakpoint,
          reason: `sealed at the ${placed.find((p) => p.id === breakpoint)?.label ?? breakpoint}`,
        };
  });
}

/** Place the markers, count what is left, and line the budget segments up with them. */
export function planBreakpoints(
  shape: RequestShape,
  limit: number = DEFAULT_BREAKPOINT_LIMIT,
): BreakpointPlan {
  const placed = placeBreakpoints(shape);
  return {
    placed,
    limit,
    free: Math.max(limit - placed.length, 0),
    uncached: placed.length === 0,
    alignment: alignSegments(placed, shape),
  };
}

/**
 * One lowercase line stating how many markers are spent, what is free, and the
 * consequence when nothing is. Never blames the user for a provider ceiling.
 */
export function formatBreakpointPlan(plan: BreakpointPlan): string {
  if (plan.uncached) {
    return "cache: no breakpoints placed - nothing is cached, every turn pays full input price";
  }
  const unsealed = plan.alignment.filter((row) => row.breakpoint === undefined);
  const spent = `${plan.placed.length} of ${plan.limit} cache breakpoints spent`;
  if (plan.free === 0 && unsealed.length === 0) {
    return `cache: ${spent} - a new budget boundary has to displace one, not add one`;
  }
  if (unsealed.length > 0) {
    const names = unsealed.map((row) => row.segment).join(", ");
    return `cache: ${spent}, ${names} unsealed - ${unsealed[0]?.reason ?? ""}`;
  }
  return `cache: ${spent}, ${plan.free} free`;
}
