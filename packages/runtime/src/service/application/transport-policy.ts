import { isRecord } from "../../../../protocol/src/value-guards.ts";
import type {
  StreamStallPolicy,
  TransientRetryPolicy,
} from "../../providers/_shared/transient-retry.ts";
import type { McpBudget } from "../../mcp/connection-runtime.ts";
import { type McpClientPolicy, parseMcpClientPolicy } from "../../mcp/client-policy.ts";
import { resolveFallbacks } from "../../profiles/child-work.ts";
import type {
  AccountQuota,
  ModelFallbackPolicy,
  QuotaPolicy,
} from "../../sessions/provider-fallback.ts";
import { isModelRole } from "../../profiles/model-roles.ts";
import { LIVE_TUNING_KEYS } from "../../live-tuning-keys.ts";
import { parseRuntimeTuning, type RuntimeTuning } from "../../tuning.ts";
import { exactKeys } from "./rpc-frames.ts";

/** The user's transport settings, as the client sends them with its runtime policy. */
export interface TransportPolicy {
  readonly providerRetry?: TransientRetryPolicy;
  readonly providerStall?: StreamStallPolicy;
  readonly providerMaxInFlight?: number;
  readonly responsesWebsockets?: boolean;
  readonly museCodeStore?: boolean;
  /** Requests in flight at once per provider id, over the overall cap. */
  readonly providerMaxInFlightBy?: Readonly<Record<string, number>>;
  readonly mcpBudget?: McpBudget;
  readonly mcpClient?: McpClientPolicy;
  /** The part of the runtime's tuning that follows the settings while it runs. */
  readonly liveTuning?: RuntimeTuning;
  readonly pluginIdleStopMinutes?: number;
  readonly modelFallback?: ModelFallbackPolicy;
}

const whole = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

function parseQuota(value: unknown): QuotaPolicy | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "reservePct",
      "accounts",
      ...(value["select"] === undefined ? [] : ["select"]),
    ]) ||
    !whole(value["reservePct"], 0, 99) ||
    !Array.isArray(value["accounts"]) ||
    value["accounts"].length > 32
  )
    return undefined;
  if (value["select"] !== undefined && value["select"] !== "headroom") return undefined;
  const accounts: AccountQuota[] = [];
  for (const item of value["accounts"] as unknown[]) {
    if (
      !isRecord(item) ||
      typeof item["credentialReference"] !== "string" ||
      item["credentialReference"] === "" ||
      !whole(item["priority"], -1000, 1000) ||
      typeof item["disabled"] !== "boolean" ||
      (item["reservePct"] !== undefined && !whole(item["reservePct"], 0, 99)) ||
      !Object.keys(item).every((k) =>
        ["credentialReference", "priority", "disabled", "reservePct"].includes(k),
      )
    )
      return undefined;
    accounts.push(item as unknown as AccountQuota);
  }
  return {
    reservePct: value["reservePct"],
    accounts,
    ...(value["select"] === undefined ? {} : { select: "headroom" as const }),
  };
}

/** `family/model` or `family/*`; a role name has no slash, so the two key kinds never collide. */
const isModelKey = (key: string) => /^[^/\s]+\/[^\s]+$/u.test(key);

/** The model chain of a turn: its steps are checked like a role's fallback chain. */
function parseModelFallback(value: unknown): ModelFallbackPolicy | undefined {
  if (
    !isRecord(value) ||
    !exactKeys(
      Object.fromEntries(
        Object.entries(value).filter(
          ([key]) =>
            key !== "roleChains" &&
            key !== "modelChains" &&
            key !== "promotion" &&
            key !== "quota" &&
            key !== "localRoles" &&
            key !== "localAllowRemote",
        ),
      ),
      ["chain", "revert", "on"],
    ) ||
    (value["revert"] !== "next-turn" && value["revert"] !== "stay") ||
    (value["on"] !== "all" && value["on"] !== "rate-limit" && value["on"] !== "unavailable") ||
    !Array.isArray(value["chain"])
  )
    return undefined;
  try {
    const quota = parseQuota(value["quota"]);
    if (value["quota"] !== undefined && quota === undefined) return undefined;
    const roles = value["roleChains"];
    if (roles !== undefined && (!isRecord(roles) || !Object.keys(roles).every(isModelRole)))
      return undefined;
    const local = value["localRoles"];
    const allow = value["localAllowRemote"];
    if (
      (local !== undefined && (!Array.isArray(local) || !local.every(isModelRole))) ||
      (allow !== undefined && typeof allow !== "boolean")
    )
      return undefined;
    const models = value["modelChains"];
    if (models !== undefined && (!isRecord(models) || !Object.keys(models).every(isModelKey)))
      return undefined;
    const promotion = value["promotion"];
    const promoted: Record<string, unknown> | undefined = isRecord(promotion)
      ? (promotion["targets"] as Record<string, unknown>)
      : undefined;
    if (
      promotion !== undefined &&
      (!isRecord(promoted) || !Object.keys(promoted).every(isModelKey))
    )
      return undefined;
    const chains = resolveFallbacks({
      chain: value["chain"],
      ...(roles as object),
      ...(models as object),
      ...Object.fromEntries(Object.entries(promoted ?? {}).map(([k, ref]) => [`>${k}`, [ref]])),
    });
    const chain = chains?.["chain"];
    return (
      chain && {
        chain,
        revert: value["revert"],
        on: value["on"],
        ...(quota === undefined ? {} : { quota }),
        ...(local === undefined ? {} : { localRoles: [...new Set(local)] }),
        ...(allow === undefined ? {} : { localAllowRemote: allow }),
        ...(roles === undefined
          ? {}
          : { roleChains: Object.fromEntries(Object.keys(roles).map((r) => [r, chains?.[r]])) }),
        ...(promoted === undefined
          ? {}
          : {
              promotion: {
                targets: Object.fromEntries(
                  Object.keys(promoted).flatMap((k) => {
                    const ref = chains?.[`>${k}`]?.[0];
                    return ref === undefined ? [] : [[k, ref]];
                  }),
                ),
              },
            }),
        ...(models === undefined
          ? {}
          : {
              modelChains: Object.fromEntries(
                Object.keys(models).map((k) => [k, chains?.[k] ?? []]),
              ),
            }),
      }
    );
  } catch {
    return undefined;
  }
}

/** Checks the transport part of an untrusted policy; the message names what is out of bounds. */
export function parseTransportPolicy(
  params: Record<string, unknown> | undefined,
): TransportPolicy | string {
  const retry = params?.["providerRetry"];
  const stall = params?.["providerStall"];
  const inFlight = params?.["providerMaxInFlight"];
  const websockets = params?.["providerResponsesWebsockets"];
  const museStore = params?.["providerMuseCodeStore"];
  const inFlightBy = params?.["providerMaxInFlightBy"];
  const mcp = params?.["mcpBudget"];
  const fallback = params?.["modelFallback"];
  const client = params?.["mcpClient"];
  const plugins = params?.["plugins"];
  if (
    plugins !== undefined &&
    (!isRecord(plugins) ||
      !Object.keys(plugins).every((k) => k === "toolDeadlines" || k === "idleStopMinutes"))
  )
    return "invalid plugin settings";
  const idleStop = plugins?.["idleStopMinutes"];
  if (idleStop !== undefined && !whole(idleStop, 0, 1440))
    return "invalid plugin idle-stop minutes";
  const live = params?.["liveTuning"];
  let liveTuning: RuntimeTuning | undefined;
  if (live !== undefined) {
    try {
      if (
        !isRecord(live) ||
        !Object.keys(live).every((k) => (LIVE_TUNING_KEYS as readonly string[]).includes(k))
      )
        return "invalid live tuning";
      liveTuning = parseRuntimeTuning(JSON.stringify(live));
    } catch {
      return "invalid live tuning";
    }
  }
  const mcpClient = client === undefined ? undefined : parseMcpClientPolicy(client);
  if (client !== undefined && mcpClient === undefined) return "invalid MCP client settings";
  if (
    retry !== undefined &&
    !(
      isRecord(retry) &&
      exactKeys(retry, ["maxAttempts", "baseDelayMs", "maxDelayMs"]) &&
      whole(retry["maxAttempts"], 0, 10) &&
      whole(retry["baseDelayMs"], 100, 60_000) &&
      whole(retry["maxDelayMs"], 1000, 600_000)
    )
  )
    return "invalid provider retry settings";
  if (
    stall !== undefined &&
    !(
      isRecord(stall) &&
      exactKeys(stall, ["firstEventMs", "idleMs"]) &&
      whole(stall["firstEventMs"], 0, 600_000) &&
      whole(stall["idleMs"], 0, 600_000)
    )
  )
    return "invalid stream stall settings";
  if (inFlight !== undefined && !whole(inFlight, 1, 16)) return "invalid provider concurrency";
  if (websockets !== undefined && typeof websockets !== "boolean")
    return "invalid OpenAI Responses WebSockets setting";
  if (museStore !== undefined && typeof museStore !== "boolean")
    return "invalid Muse Code storage setting";
  if (
    inFlightBy !== undefined &&
    !(
      isRecord(inFlightBy) &&
      Object.keys(inFlightBy).length <= 64 &&
      Object.entries(inFlightBy).every(
        ([provider, cap]) => /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(provider) && whole(cap, 1, 16),
      )
    )
  )
    return "invalid per-provider concurrency";
  if (
    mcp !== undefined &&
    !(
      isRecord(mcp) &&
      exactKeys(mcp, ["connectMs", "sessionMs"]) &&
      whole(mcp["connectMs"], 1000, 30_000) &&
      whole(mcp["sessionMs"], 60_000, 240 * 60_000)
    )
  )
    return "invalid MCP timeouts";
  const modelFallback = fallback === undefined ? undefined : parseModelFallback(fallback);
  if (fallback !== undefined && modelFallback === undefined) return "invalid model fallback";
  return {
    ...(modelFallback === undefined ? {} : { modelFallback }),
    ...(retry === undefined ? {} : { providerRetry: retry as unknown as TransientRetryPolicy }),
    ...(stall === undefined ? {} : { providerStall: stall as unknown as StreamStallPolicy }),
    ...(inFlight === undefined ? {} : { providerMaxInFlight: inFlight }),
    ...(websockets === undefined ? {} : { responsesWebsockets: websockets }),
    ...(museStore === undefined ? {} : { museCodeStore: museStore }),
    ...(inFlightBy === undefined
      ? {}
      : { providerMaxInFlightBy: inFlightBy as Readonly<Record<string, number>> }),
    ...(mcp === undefined ? {} : { mcpBudget: mcp as unknown as McpBudget }),
    ...(mcpClient === undefined ? {} : { mcpClient }),
    ...(liveTuning === undefined ? {} : { liveTuning }),
    ...(idleStop === undefined ? {} : { pluginIdleStopMinutes: idleStop }),
  };
}
