import { hits, post, RECENCY_DAYS, results, type Engine } from "./shared.ts";

export const exa: Engine = {
  id: "exa",
  endpoint: "https://api.exa.ai/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    post(endpoint, {
      query,
      numResults: limit,
      contents: { text: { maxCharacters: 400 } },
      ...(recency
        ? {
            startPublishedDate: new Date(
              Date.now() - RECENCY_DAYS[recency] * 86_400_000,
            ).toISOString(),
          }
        : {}),
    }),
  parse: (body, engine) =>
    hits(results(body), engine, (item) => {
      const highlights = item["highlights"];
      return item["text"] ?? (Array.isArray(highlights) ? highlights.join(" ") : item["summary"]);
    }),
};
