import { get, hits, object, results, withQuery, type Engine } from "./shared.ts";

const RECENCY_SECONDS = { day: 86_400, week: 604_800, month: 2_678_400, year: 31_622_400 } as const;
const ITEM = "https://news.ycombinator.com/item?id=";

/** Algolia's Hacker News search: stories only. A story without its own link (Ask HN) points at its discussion. */
export const hackernews: Engine = {
  id: "hackernews",
  endpoint: "https://hn.algolia.com/api/v1/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    get(
      withQuery(endpoint, {
        query,
        tags: "story",
        hitsPerPage: String(limit),
        ...(recency
          ? {
              numericFilters: `created_at_i>${Math.floor(Date.now() / 1000) - RECENCY_SECONDS[recency]}`,
            }
          : {}),
      }),
    ),
  parse: (body, engine) =>
    hits(
      results(body, ["hits"]).map((hit) => {
        const story = object(hit);
        return story && { ...story, url: story["url"] || `${ITEM}${String(story["objectID"])}` };
      }),
      engine,
      (item) =>
        `${Number(item["points"] ?? 0)} points, ${Number(item["num_comments"] ?? 0)} comments`,
    ),
};
