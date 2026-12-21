import { hits, post, results, type Engine } from "./shared.ts";

const TBS = {
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
} as const;

/** Google results through Serper; the stored key is sent as `X-API-Key` (credential scheme of the same name). */
export const serper: Engine = {
  id: "serper",
  endpoint: "https://google.serper.dev/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    post(endpoint, {
      q: query,
      num: limit,
      ...(recency ? { tbs: TBS[recency] } : {}),
    }),
  parse: (body, engine) =>
    hits(
      results(body, ["organic"]).map((item) => {
        const entry =
          item && typeof item === "object" ? (item as Record<string, unknown>) : undefined;
        return entry && { ...entry, url: entry["link"] };
      }),
      engine,
      (item) => item["snippet"],
    ),
};
