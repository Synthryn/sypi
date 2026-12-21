import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PrivateRuntimeProvider } from "../../service/application/types.ts";
import { sharingUploadScope } from "../anthropic/image-files.ts";
import { providerFamily } from "./model-controls.ts";

/** Effort words low to high; a value outside the ladder is never clamped, only passed on. */
const LADDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const WORD = new RegExp(`\\b(?:${LADDER.join("|")})\\b`, "gu");
/** What a host says right before it lists the values it takes. */
const LIST_MARKER =
  /(?:must be (?:one of|either)|should be|\bsupported values?(?: are)?|allowed(?: values?)?|one of|expected)\b/iu;

/**
 * Reads a refusal of the effort value: `undefined` when the reply is not one, else the values the
 * host named (empty when it named none, so only the value sent is known to be refused).
 */
export function unsupportedEffort(
  status: number,
  text: string,
): { readonly allowed: readonly string[] } | undefined {
  if ((status !== 400 && status !== 422) || !/effort/iu.test(text)) return undefined;
  if (!/unsupported|not supported|invalid|must be|should be|one of|allowed/iu.test(text))
    return undefined;
  const marker = LIST_MARKER.exec(text);
  const tail = marker === null ? "" : text.slice(marker.index + marker[0].length);
  return { allowed: [...new Set(tail.match(WORD))] };
}

interface Support {
  accepted?: string[];
  refused: string[];
}

export interface EffortSupport {
  /** The value to send in place of `effort`: itself, the nearest accepted one, or `undefined` to omit the field. */
  clamp(provider: string, model: string, effort: string): string | undefined;
  /** Notes a refusal of `sent` and the values the host named, if any. */
  refuse(provider: string, model: string, sent: string, allowed: readonly string[]): void;
}

const key = (provider: string, model: string) => JSON.stringify([provider, model]);
const rank = (value: string) => LADDER.indexOf(value as (typeof LADDER)[number]);

/** Nearest of `pool` to `effort` on the ladder, the lower one on a tie. */
function nearest(effort: string, pool: readonly string[]): string | undefined {
  const at = rank(effort);
  let best: string | undefined;
  let gap = Infinity;
  for (const candidate of pool) {
    const distance = Math.abs(rank(candidate) - at);
    if (distance < gap || (distance === gap && rank(candidate) < rank(best ?? candidate))) {
      best = candidate;
      gap = distance;
    }
  }
  return best;
}

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;

/** Per provider and model, kept in `file` so a refused value is not sent again after a restart. */
export function openEffortSupport(file: string): EffortSupport {
  const known = new Map<string, Support>();
  try {
    const stored: unknown = JSON.parse(readFileSync(file, "utf8"));
    const entries = (stored as { version?: unknown; entries?: unknown } | null)?.entries;
    if (typeof entries === "object" && entries !== null)
      for (const [name, raw] of Object.entries(entries)) {
        const refused = strings((raw as { refused?: unknown } | null)?.refused);
        const accepted = strings((raw as { accepted?: unknown } | null)?.accepted);
        if (refused !== undefined)
          known.set(name, { refused, ...(accepted === undefined ? {} : { accepted }) });
      }
  } catch {
    // Missing or corrupt: nothing is known yet; the next refusal writes it afresh.
  }

  function save(): void {
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = join(dirname(file), `.effort-support.${process.pid}.tmp`);
      writeFileSync(temporary, JSON.stringify({ version: 1, entries: Object.fromEntries(known) }), {
        mode: 0o600,
      });
      renameSync(temporary, file);
    } catch {
      // What was learned still serves this run; the host will say so again next time.
    }
  }

  return {
    clamp(provider, model, effort) {
      const entry = known.get(key(provider, model));
      if (entry === undefined || rank(effort) < 0) return effort;
      if (entry.accepted !== undefined) {
        const pool = entry.accepted.filter((value) => rank(value) >= 0);
        return pool.includes(effort) ? effort : nearest(effort, pool);
      }
      if (!entry.refused.includes(effort)) return effort;
      return nearest(
        effort,
        LADDER.filter((value) => !entry.refused.includes(value) && value !== "none"),
      );
    },
    refuse(provider, model, sent, allowed) {
      const name = key(provider, model);
      const entry = known.get(name) ?? { refused: [] };
      if (allowed.length > 0) entry.accepted = allowed.filter((value) => value !== sent);
      if (!entry.refused.includes(sent)) entry.refused.push(sent);
      known.set(name, entry);
      save();
    },
  };
}

type Edit = { value: string; set(next: string | undefined): void };

/** Where the request body carries the effort: the field of each dialect that takes one. */
function effortField(body: Record<string, unknown>): Edit | undefined {
  if (typeof body["reasoning_effort"] === "string")
    return {
      value: body["reasoning_effort"],
      set: (next) => {
        if (next === undefined) delete body["reasoning_effort"];
        else body["reasoning_effort"] = next;
      },
    };
  for (const holder of ["reasoning", "output_config"]) {
    const inner = body[holder];
    if (typeof inner !== "object" || inner === null || Array.isArray(inner)) continue;
    const fields = inner as Record<string, unknown>;
    if (typeof fields["effort"] !== "string") continue;
    return {
      value: fields["effort"],
      set: (next) => {
        if (next !== undefined) fields["effort"] = next;
        else {
          Reflect.deleteProperty(fields, "effort");
          if (Object.keys(fields).length === 0) Reflect.deleteProperty(body, holder);
        }
      },
    };
  }
  return undefined;
}

/**
 * Sends the effort the host is known to take, and when the host refuses the value anyway, learns
 * from its reply and sends the request once more with the nearest one. A refusal arrives before
 * any output, so nothing of the first answer reaches the turn.
 */
export function rememberingEffort(
  send: typeof fetch,
  support: EffortSupport,
  provider: string,
  model: string,
): typeof fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") return send(input, init);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(init.body);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        return send(input, init);
      body = parsed as Record<string, unknown>;
    } catch {
      return send(input, init);
    }
    const field = effortField(body);
    if (field === undefined) return send(input, init);
    const wanted = field.value;
    const first = support.clamp(provider, model, wanted);
    if (first !== wanted) field.set(first);
    const reply = await send(
      input,
      first === wanted ? init : { ...init, body: JSON.stringify(body) },
    );
    if (reply.ok || first === undefined) return reply;
    const refusal = unsupportedEffort(reply.status, await reply.clone().text());
    if (refusal === undefined) return reply;
    support.refuse(provider, model, first, refusal.allowed);
    const second = support.clamp(provider, model, wanted);
    if (second === first) return reply;
    field.set(second);
    return send(input, { ...init, body: JSON.stringify(body) });
  };
}

const opened = new Map<string, EffortSupport>();

/** The one store of a state directory, shared by every turn of the runtime. */
export function effortSupportIn(stateDirectory: string): EffortSupport {
  let support = opened.get(stateDirectory);
  if (support === undefined) {
    support = openEffortSupport(join(stateDirectory, "effort-support.json"));
    opened.set(stateDirectory, support);
  }
  return support;
}

/** The provider with its requests sent at the effort its host is known to take. */
export function withEffortMemory(
  provider: PrivateRuntimeProvider,
  stateDirectory: string,
): PrivateRuntimeProvider {
  return {
    ...provider,
    fetcher: sharingUploadScope(
      provider.fetcher,
      rememberingEffort(
        provider.fetcher,
        effortSupportIn(stateDirectory),
        provider.providerId ?? providerFamily(provider),
        provider.selection.model,
      ),
    ),
  };
}
