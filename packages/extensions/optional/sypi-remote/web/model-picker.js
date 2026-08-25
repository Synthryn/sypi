const MAX_PROVIDERS = 256;
const MAX_MODELS_PER_PROVIDER = 1024;

function record(value) {
  return value !== null && typeof value === "object" ? value : undefined;
}

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

function modelRef(provider, id) {
  return { provider, id };
}

function normalizeModel(provider, value) {
  const source = record(value);
  const id = text(source?.id);
  if (id === "") return undefined;
  const name = text(source?.name, id);
  const input = Array.isArray(source?.input)
    ? source.input.filter((item) => typeof item === "string" && item.trim() !== "").slice(0, 8)
    : [];
  return {
    id,
    name,
    input,
    available: source?.available === true,
    provider,
  };
}

function normalizeProvider(value) {
  const source = record(value);
  const id = text(source?.id);
  if (id === "") return undefined;
  const models = Array.isArray(source?.models)
    ? source.models
        .slice(0, MAX_MODELS_PER_PROVIDER)
        .map((model) => normalizeModel(id, model))
        .filter((model) => model !== undefined)
    : [];
  const configured = source?.configured === true;
  const available = configured && models.some((model) => model.available);
  return {
    id,
    name: text(source?.name, id),
    configured,
    available,
    reason:
      configured && available
        ? "available"
        : configured
          ? "unavailable on host"
          : "configure on host",
    models,
  };
}

export function normalizeModelCatalog(value) {
  const source = record(value);
  const sessionId = text(source?.sessionId);
  const activeSource = record(source?.active);
  const activeProvider = text(activeSource?.provider);
  const activeId = text(activeSource?.id);
  const active =
    activeProvider !== "" && activeId !== "" ? modelRef(activeProvider, activeId) : undefined;
  const providers = Array.isArray(source?.providers)
    ? source.providers
        .slice(0, MAX_PROVIDERS)
        .map(normalizeProvider)
        .filter((provider) => provider !== undefined)
    : [];
  return { sessionId, active, providers };
}

export function modelKey(provider, id) {
  return `${provider}\u0000${id}`;
}

export function modelCatalogMatchesSession(catalog, sessionId) {
  return catalog.sessionId !== "" && catalog.sessionId === sessionId;
}

export function modelCatalogMatchesActive(catalog, active) {
  const catalogActive = catalog.active;
  const activeSource = record(active);
  const activeProvider = text(activeSource?.provider);
  const activeId = text(activeSource?.id);
  const nextActive =
    activeProvider !== "" && activeId !== "" ? modelRef(activeProvider, activeId) : undefined;
  if (catalogActive === undefined || nextActive === undefined) return catalogActive === nextActive;
  return catalogActive.provider === nextActive.provider && catalogActive.id === nextActive.id;
}

export function modelInputLabel(input) {
  return input.length === 0 ? "text" : input.join(" · ");
}

export function filterModelCatalog(catalog, query) {
  const needle = query.trim().replaceAll(/\s+/gu, " ").toLocaleLowerCase();
  if (needle === "") return catalog.providers;
  return catalog.providers
    .map((provider) => {
      const providerMatch = [provider.id, provider.name].some((value) =>
        value.toLocaleLowerCase().includes(needle),
      );
      const models = providerMatch
        ? provider.models
        : provider.models.filter((model) =>
            [model.id, model.name].some((value) => value.toLocaleLowerCase().includes(needle)),
          );
      return models.length === 0 ? undefined : { ...provider, models };
    })
    .filter((provider) => provider !== undefined);
}

export function modelFor(catalog, provider, id) {
  const providerRecord = catalog.providers.find((candidate) => candidate.id === provider);
  return providerRecord?.models.find((candidate) => candidate.id === id);
}
