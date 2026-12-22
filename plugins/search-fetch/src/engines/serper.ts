import { GOOGLE_TBS, hits, object, post, results, type Engine } from "./shared.ts";

/** Google results through Serper; the stored key is sent as `X-API-Key` (credential scheme of the same name). */
export const serper: Engine = {
  id: "serper",
  endpoint: "https://google.serper.dev/search",
  tolerantOfCut: false,
  request: (endpoint, query, limit, _params, recency) =>
    post(endpoint, {
      q: query,
      num: limit,
      ...(recency ? { tbs: GOOGLE_TBS[recency] } : {}),
    }),
  parse: (body, engine) =>
    hits(
      results(body, ["organic"]).map((item) => {
        const entry = object(item);
        return entry && { ...entry, url: entry["link"] };
      }),
      engine,
      (item) => item["snippet"],
    ),
};
