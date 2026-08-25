/** Provider ceiling on `cache_control` markers per request. */
export const DEFAULT_BREAKPOINT_LIMIT = 4;
/**
 * Markers the provider will place for this request shape, in the order the
 * prefix is assembled. Order matters: a marker only helps the segments before
 * it, so the list doubles as the sealed-prefix boundary list.
 */
export function placeBreakpoints(shape) {
  if (!shape.caching) return [];
  const placed = [];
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
export function alignSegments(placed, shape) {
  const sealed = new Map();
  for (const point of placed) {
    if (point.sealsSegment) sealed.set(point.segment, point.id);
  }
  const reasons = {
    tools: shape.hasTools
      ? "the provider rejects cache markers on tool definitions, so the schemas are re-sent every turn"
      : "the request carries no tools",
    system: "prompt caching is off, so no marker is placed anywhere",
    messages: "the request carries no messages yet",
  };
  return ["tools", "system", "messages"].map((segment) => {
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
export function planBreakpoints(shape, limit = DEFAULT_BREAKPOINT_LIMIT) {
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
export function formatBreakpointPlan(plan) {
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
