/** Build Settings-owned routing facts without network access or profile mutation. */
export function providerRoutingRoute(modelId, pins, cachedProviders) {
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
export function nextPin(pins, modelId, choice) {
  const next = { ...pins };
  if (choice === "automatic") delete next[modelId];
  else next[modelId] = choice;
  return next;
}
