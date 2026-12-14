import { hits, results, withQuery, type Engine } from "./shared.ts";

/** The query is the URL path (`s.jina.ai/<query>`); the stored token is sent as `Authorization: Bearer`. */
export const jina: Engine = {
  id: "jina",
  endpoint: "https://s.jina.ai/",
  tolerantOfCut: false,
  request: (endpoint, query, limit) => ({
    method: "GET",
    url: withQuery(new URL(encodeURIComponent(query), endpoint.replace(/\/?$/u, "/")).href, {
      count: String(limit),
    }),
    // No page bodies: the snippet is the result's description.
    headers: { Accept: "application/json", "X-Respond-With": "no-content" },
    body: "",
  }),
  parse: (body, engine) =>
    hits(results(body, ["data"]), engine, (item) => item["description"] ?? item["content"]),
};
