import { get, hits, object, results, withQuery, type Engine } from "./shared.ts";

/** A YaCy peer's JSON search (`/yacysearch.json`); the user supplies the peer's address. */
export const yacy: Engine = {
  id: "yacy",
  endpoint: undefined,
  tolerantOfCut: false,
  request: (endpoint, query, limit) =>
    get(
      withQuery(endpoint, {
        query,
        maximumRecords: String(limit),
        contentdom: "text",
      }),
    ),
  parse: (body, engine) =>
    hits(
      results(body, ["channels"])
        .flatMap((channel) => {
          const items = object(channel)?.["items"];
          return Array.isArray(items) ? items : [];
        })
        .map((item) => {
          const entry = object(item);
          return entry && { ...entry, url: entry["link"] };
        }),
      engine,
      (item) => item["description"],
    ),
};
