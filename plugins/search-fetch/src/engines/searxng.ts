import { get, hits, results, withQuery, type Engine } from "./shared.ts";

export const searxng: Engine = {
  id: "searxng",
  endpoint: undefined,
  tolerantOfCut: false,
  request: (endpoint, query, _limit, params, recency) =>
    get(
      withQuery(endpoint, {
        ...params,
        q: query,
        format: "json",
        ...(recency ? { time_range: recency } : {}),
      }),
    ),
  parse: (body, engine) => hits(results(body), engine, (item) => item["content"]),
};
