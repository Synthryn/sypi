import { hits, post, results, type Engine } from "./shared.ts";

/** The stored token is sent as `x-api-key` (credential scheme `X-API-Key`). */
export const parallel: Engine = {
  id: "parallel",
  endpoint: "https://api.parallel.ai/v1/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit) =>
    post(endpoint, {
      objective: query,
      search_queries: [query],
      mode: "fast",
      max_chars_total: limit * 2000,
    }),
  parse: (body, engine) =>
    hits(results(body), engine, (item) =>
      Array.isArray(item["excerpts"]) ? item["excerpts"].join(" ") : undefined,
    ),
};
