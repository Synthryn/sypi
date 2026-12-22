import { GOOGLE_TBS, hits, json, object, post, results, type Engine } from "./shared.ts";

export const firecrawl: Engine = {
  id: "firecrawl",
  endpoint: "https://api.firecrawl.dev/v1/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    post(endpoint, { query, limit, ...(recency ? { tbs: GOOGLE_TBS[recency] } : {}) }),
  parse(body, engine) {
    const reply = object(json(body));
    if (reply?.["success"] === false) throw new Error("Firecrawl reported that the search failed");
    // `data` is the result list; newer responses group it by source under `data.web`.
    const path = Array.isArray(reply?.["data"]) ? ["data"] : ["data", "web"];
    return hits(results(body, path), engine, (item) => item["description"] ?? item["snippet"]);
  },
};
