import type { SypiConfig } from "../config/schema.ts";

const refs = (chain: readonly { credential: string; model: string }[]) =>
  chain.map((step) => ({ credentialReference: step.credential, modelReference: step.model }));

/** Role keys have no slash; `family/model` and `family/*` keys name the chosen model of a main-session turn. */
function fallbackChains(
  chains: Readonly<Record<string, readonly { credential: string; model: string }[]>>,
) {
  const entries = Object.entries(chains).map(([key, chain]) => [key, refs(chain)] as const);
  const roles = entries.filter(([key]) => !key.includes("/"));
  const models = entries.filter(([key]) => key.includes("/"));
  return {
    ...(roles.length === 0 ? {} : { roleChains: Object.fromEntries(roles) }),
    ...(models.length === 0 ? {} : { modelChains: Object.fromEntries(models) }),
  };
}

/** The per-model chains plus, with context promotion on and a target named, where an overflowing turn may move. */
export function fallbackChainsPolicy(models: SypiConfig["models"]) {
  const targets = Object.entries(models.contextPromotionTargets);
  return {
    ...fallbackChains(models.fallbackChains),
    ...(models.contextPromotion === "on" && targets.length > 0
      ? {
          promotion: {
            targets: Object.fromEntries(
              targets.map(([key, step]) => [
                key,
                { credentialReference: step.credential, modelReference: step.model },
              ]),
            ),
          },
        }
      : {}),
  };
}
