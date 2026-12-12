import { join } from "node:path";
import type { CatalogBucket, CatalogModel } from "./entry.ts";
import { findModel } from "./match.ts";
import { defaultModelInfo, listedFacts, mergeFacts } from "./merge.ts";
import { CATALOG_TTL_MS, createCatalogStore } from "./store.ts";
import type { CatalogSource, ModelCatalogs, ResolveModelsInput } from "./types.ts";

export { intersectEfforts } from "./merge.ts";
export * from "./types.ts";

/** One enabled source as it sees this provider: the listing, or a catalog's bucket. */
interface View {
  readonly facts: (id: string) => CatalogModel | undefined;
  readonly ids: () => string[];
}

const bucketView = (bucket: CatalogBucket): View => ({
  facts: (id) => findModel(bucket, id),
  ids: () => Object.keys(bucket),
});

export function createModelCatalogs(options: {
  stateDirectory: string;
  fetcher: typeof fetch;
  now?: () => number;
}): ModelCatalogs {
  const now = options.now ?? Date.now;
  const listeners = new Set<() => void>();
  const store = createCatalogStore({
    directory: join(options.stateDirectory, "model-catalogs"),
    fetcher: options.fetcher,
    now,
    onChanged: () => {
      for (const listener of listeners) listener();
    },
  });

  async function load(source: CatalogSource, input: ResolveModelsInput) {
    const hit = await store.cached(source);
    if (input.offline) return hit?.data;
    if (hit === undefined) return (await store.refresh(source, input.signal))?.data;
    if (now() - hit.fetchedAt >= CATALOG_TTL_MS) void store.refresh(source);
    return hit.data;
  }

  return {
    async resolve(input) {
      const sources = [...new Set(input.sources)];
      const catalogs = new Map<CatalogSource, CatalogBucket | undefined>();
      await Promise.all(
        sources.map(async (source) => {
          if (source === "provider") return;
          const key = input.keys?.[source];
          if (key === null) return;
          catalogs.set(source, (await load(source, input))?.[key ?? input.providerId]);
        }),
      );

      const views: View[] = [];
      let listedView: View | undefined;
      for (const source of sources) {
        if (source === "provider") {
          if (input.listed === undefined) continue;
          const byId = new Map(input.listed.map((model) => [model.id, model]));
          listedView = {
            facts: (id) => {
              const model = byId.get(id);
              return model === undefined ? undefined : listedFacts(model);
            },
            ids: () => [...byId.keys()],
          };
          views.push(listedView);
        } else {
          const bucket = catalogs.get(source);
          if (bucket !== undefined) views.push(bucketView(bucket));
        }
      }

      // A listing is the account's entitlement; else the first catalog that knows the provider.
      const members = (listedView ?? views[0])?.ids();
      if (members === undefined || members.length === 0)
        return [defaultModelInfo(input.defaultModel)];
      return members.map((id) =>
        mergeFacts(
          id,
          views.flatMap((view) => view.facts(id) ?? []),
        ),
      );
    },
    onRefresh(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
