import { get, hits, results, withQuery, type Engine } from "./shared.ts";

/** The stored token is sent as `X-Subscription-Token` (credential scheme of the same name). */
export const brave: Engine = {
  id: "brave",
  endpoint: "https://api.search.brave.com/res/v1/web/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    get(
      withQuery(endpoint, {
        q: query,
        count: String(limit),
        ...(recency ? { freshness: `p${recency[0]}` } : {}),
      }),
    ),
  parse: (body, engine) =>
    hits(results(body, ["web", "results"]), engine, (item) => item["description"]),
};
