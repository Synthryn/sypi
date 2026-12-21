import { get, hits, results, type Engine } from "./shared.ts";

/** Marginalia's keyless public search (`/public/search/<query>`); the `public` key it carries is not a secret, so no credential is needed. */
export const marginalia: Engine = {
  id: "marginalia",
  endpoint: "https://api.marginalia.nu/public/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit) =>
    get(`${endpoint.replace(/\/$/u, "")}/${encodeURIComponent(query)}?count=${limit}`),
  parse: (body, engine) => hits(results(body), engine, (item) => item["description"]),
};
