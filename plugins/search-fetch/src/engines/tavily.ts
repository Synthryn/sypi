import { hits, post, results, type Engine } from "./shared.ts";

export const tavily: Engine = {
  id: "tavily",
  endpoint: "https://api.tavily.com/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    post(endpoint, {
      query,
      max_results: limit,
      search_depth: "basic",
      ...(recency ? { time_range: recency } : {}),
    }),
  parse: (body, engine) => hits(results(body), engine, (item) => item["content"]),
};
