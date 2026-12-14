import { parse, textOf, type El } from "../dom.ts";
import {
  find,
  flag,
  text,
  unreadable,
  webUrl,
  withQuery,
  type Engine,
  type Hit,
} from "./shared.ts";

const WITH_DATE = { day: "d", week: "w", month: "m", year: "y" } as const;
const own = (url: string) => /(?:^|\.)startpage\.com$/u.test(new URL(url).hostname);

/** Startpage's server-rendered results: `div.result` blocks inside `div.w-gl`, with direct links. */
export const startpage: Engine = {
  id: "startpage",
  endpoint: "https://www.startpage.com/sp/search",
  tolerantOfCut: true,
  request: (endpoint, query, _limit, _params, recency) => ({
    method: "GET",
    url: withQuery(endpoint, { query, ...(recency ? { with_date: WITH_DATE[recency] } : {}) }),
    headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; SyPi search)" },
    body: "",
  }),
  parse(body, engine) {
    const root = parse(body);
    const blocks = find(root, (el) => el.tag === "div" && flag(el, "result"));
    // Neither the results wrapper nor a result block: a challenge page or a changed layout.
    if (blocks.length === 0 && find(root, (el) => flag(el, "w-gl")).length === 0)
      throw unreadable(engine);
    const found = blocks.flatMap((block): Hit[] => {
      const link = find(block, (el) => el.tag === "a" && flag(el, "result-link"))[0];
      const url = webUrl(link?.attrs["href"]);
      if (!link || !url || own(url)) return [];
      const snippet = find(block, (el: El) => el.tag === "p" && flag(el, "description"))[0];
      return [
        {
          title: text(textOf(link), 512) || url,
          url,
          snippet: snippet ? text(textOf(snippet), 512) : "",
          engine,
        },
      ];
    });
    // Result blocks with nothing readable inside them are a changed layout, not an empty answer.
    if (blocks.length > 0 && found.length === 0) throw unreadable(engine);
    return found;
  },
};
