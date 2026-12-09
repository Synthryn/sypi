import type { ProviderCatalogueEntry } from "../../../protocol/src/provider-auth-contract.ts";

/** Hosts with a hand-written Chat Completions service, so none is a registry descriptor. */
export const HAND_WRITTEN_ENTRIES: readonly ProviderCatalogueEntry[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    auth: "api-key",
    envKeys: ["OPENROUTER_API_KEY"],
    status: "offline-tested",
    quirks: ["routing options (order, fallbacks, data policy) go in the account options"],
    routable: true,
  },
  ...(
    [
      ["deepinfra", "DeepInfra", "DEEPINFRA_API_KEY"],
      ["gmi-cloud", "GMI Cloud", "GMI_API_KEY"],
      ["stepfun", "StepFun", "STEPFUN_API_KEY"],
    ] as const
  ).map(
    ([id, label, envKey]): ProviderCatalogueEntry => ({
      id,
      label,
      auth: "api-key",
      envKeys: [envKey],
      status: "offline-tested",
      quirks: ["the model id is whatever the host serves; type the one to use"],
      routable: true,
    }),
  ),
];
