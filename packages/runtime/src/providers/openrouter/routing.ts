/**
 * Routing a user does not have to write by hand. Every field has a default; a partial object
 * (or none) is completed here so the stored provider options always satisfy the adapter.
 */
export interface OpenRouterRoutingChoices {
  only?: string[];
  dataCollection: "allow" | "deny";
  allowFallbacks: boolean;
  sort?: "price" | "throughput" | "latency";
  requireParameters: boolean;
}
/** Privacy first (no training on prompts), reliability second (fall back), tools always honoured. */
export const OPENROUTER_ROUTING_DEFAULTS: OpenRouterRoutingChoices = {
  dataCollection: "deny",
  allowFallbacks: true,
  requireParameters: true,
};

/**
 * Complete provider options JSON for an OpenRouter account. Accepts the empty string, a bare
 * routing object, or the full `{"chat-completions":{...}}` form; user-supplied fields override
 * the defaults and the adapter still validates the result.
 */
export function openrouterOptionsJson(optionsJson: string): string {
  let supplied: Record<string, unknown> = {};
  if (optionsJson.trim() !== "") {
    const parsed: unknown = JSON.parse(optionsJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("OpenRouter options must be a JSON object");
    supplied = parsed as Record<string, unknown>;
  }
  const wrapped = supplied["chat-completions"];
  const body =
    wrapped && typeof wrapped === "object" && !Array.isArray(wrapped)
      ? (wrapped as Record<string, unknown>)
      : supplied;
  const routing = body["openrouter"] ?? (wrapped === undefined && !("service" in body) ? body : {});
  if (!routing || typeof routing !== "object" || Array.isArray(routing))
    throw new Error("OpenRouter routing must be an object");
  return JSON.stringify({
    "chat-completions": {
      service: "openrouter",
      openrouter: { ...OPENROUTER_ROUTING_DEFAULTS, ...routing },
    },
  });
}
