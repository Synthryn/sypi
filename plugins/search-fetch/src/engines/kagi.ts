import { get, hits, object, results, withQuery, type Engine } from "./shared.ts";

/** The stored token is sent as `Authorization: Bot` (credential scheme `Bot`). */
export const kagi: Engine = {
  id: "kagi",
  endpoint: "https://kagi.com/api/v0/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit) => get(withQuery(endpoint, { q: query, limit: String(limit) })),
  parse: (body, engine) =>
    // Kagi mixes related-search entries (t: 1) into `data`; only t: 0 entries are results.
    hits(
      results(body, ["data"]).filter((item) => object(item)?.["t"] === 0),
      engine,
      (item) => item["snippet"],
    ),
};
