import { type ControlValue } from "./session-contract.ts";
import { encodePublicResult } from "./public-session-contract.ts";
import { array } from "./public-session-schema.ts";
import { snapshot, eventEnvelope } from "./public-session-views.ts";
import {
  methods,
  type PublicParams,
  type PublicResult,
  type PublicIdentity,
  type PublicLimits,
  type PublicSnapshot,
  type PublicEventEnvelope,
} from "./public-session-methods.ts";
import { PublicContractError, refuse, same, asWire } from "./public-session-errors.ts";

/** Inert history cursor: replay cannot install or mint attachment-local action bindings. */
export class PublicReplayCursor {
  readonly identity: PublicIdentity;
  #cursor: string;
  readonly #snapshotFloor: bigint;
  #last: PublicEventEnvelope | undefined;
  constructor(input: PublicSnapshot) {
    const initial = snapshot(asWire(input));
    this.identity = initial.identity;
    this.#cursor = initial.cursor;
    this.#snapshotFloor = BigInt(initial.cursor);
  }
  get cursor(): string {
    return this.#cursor;
  }
  apply(input: PublicEventEnvelope): "applied" | "duplicate" | "covered-by-snapshot" {
    const next = eventEnvelope(asWire(input));
    if (!same(next.identity, this.identity)) return refuse("stale-identity");
    const sequence = BigInt(next.cursor);
    const previous = BigInt(this.#cursor);
    if (sequence <= this.#snapshotFloor) return "covered-by-snapshot";
    if (sequence <= previous) {
      if (sequence === previous && same(next, this.#last)) return "duplicate";
      return refuse("repair-required");
    }
    if (sequence !== previous + 1n) return refuse("repair-required");
    this.#cursor = next.cursor;
    this.#last = next;
    return "applied";
  }
}

/** Page already-projected history, counting the full response envelope, never fragmenting events. */
export function pagePublicReplay(
  requestId: string,
  request: PublicParams<"client.session.replay">,
  retained: readonly PublicEventEnvelope[],
  selected: PublicLimits,
): PublicResult<"client.session.replay"> {
  const params = methods["client.session.replay"].params(asWire(request));
  const history = array(eventEnvelope)(retained as unknown as ControlValue);
  const events: PublicEventEnvelope[] = [];
  let current = params.afterCursor;
  const repair = (
    reason: "gap" | "conflict" | "history-changed" | "item-too-large",
  ): PublicResult<"client.session.replay"> => ({
    kind: "repair-required",
    identity: params.identity,
    reason,
  });
  const fits = (items: readonly PublicEventEnvelope[], last: string, more: boolean): boolean => {
    try {
      encodePublicResult(
        "client.session.replay",
        requestId,
        { kind: "events", identity: params.identity, events: items, cursor: last, more },
        selected,
      );
      return true;
    } catch (error) {
      if (
        (error instanceof PublicContractError && error.kind === "limit-exceeded") ||
        error instanceof SyntaxError
      )
        return false;
      throw error;
    }
  };
  let previous: PublicEventEnvelope | undefined;
  for (const item of history) {
    if (!same(item.identity, params.identity)) return repair("history-changed");
    if (previous && item.cursor === previous.cursor) {
      if (!same(item, previous)) return repair("conflict");
      continue;
    }
    if (previous && BigInt(item.cursor) !== BigInt(previous.cursor) + 1n) return repair("gap");
    previous = item;
    if (BigInt(item.cursor) <= BigInt(params.afterCursor)) continue;
    if (BigInt(item.cursor) !== BigInt(current) + 1n) return repair("gap");
    if (!fits([item], item.cursor, false)) return repair("item-too-large");
    if (events.length >= params.limit || !fits([...events, item], item.cursor, false)) {
      return { kind: "events", identity: params.identity, events, cursor: current, more: true };
    }
    events.push(item);
    current = item.cursor;
  }
  const result = {
    kind: "events",
    identity: params.identity,
    events,
    cursor: current,
    more: false,
  } as const;
  encodePublicResult("client.session.replay", requestId, result, selected);
  return result;
}
