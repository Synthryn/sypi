import { hits, post, results, type Engine } from "./shared.ts";

/** Perplexity's Search API (a ranked result list), not a chat completion; the stored token is a Bearer. */
export const perplexity: Engine = {
  id: "perplexity",
  endpoint: "https://api.perplexity.ai/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    post(endpoint, {
      query,
      max_results: limit,
      ...(recency ? { search_recency_filter: recency } : {}),
    }),
  parse: (body, engine) => hits(results(body), engine, (item) => item["snippet"]),
};
