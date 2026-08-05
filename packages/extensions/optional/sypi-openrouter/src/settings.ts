export interface ProviderRoutingChoice {
  readonly slug: string;
  readonly selected: boolean;
}

export interface ProviderRoutingRoute {
  readonly category: "models";
  readonly id: "provider-routing";
  readonly modelId: string;
  readonly pin: string | undefined;
  readonly scope: "active profile";
  readonly providers: readonly ProviderRoutingChoice[];
  readonly source: "cached" | "unavailable";
}

/** Build Settings-owned routing facts without network access or profile mutation. */
export function providerRoutingRoute(
  modelId: string,
  pins: Readonly<Record<string, string>>,
  cachedProviders: readonly string[],
): ProviderRoutingRoute {
  const pin = pins[modelId];
  const providers = [...new Set(cachedProviders)]
    .toSorted()
    .map((slug) => ({ slug, selected: slug === pin }));
  return {
    category: "models",
    id: "provider-routing",
    modelId,
    pin,
    scope: "active profile",
    providers,
    source: providers.length === 0 ? "unavailable" : "cached",
  };
}

/** "automatic" clears only the selected model pin; all other profile data stays untouched. */
export function nextPin(
  pins: Readonly<Record<string, string>>,
  modelId: string,
  choice: string | "automatic",
): Record<string, string> {
  const next = { ...pins };
  if (choice === "automatic") delete next[modelId];
  else next[modelId] = choice;
  return next;
}
