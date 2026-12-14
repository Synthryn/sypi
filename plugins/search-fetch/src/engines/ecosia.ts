import { parse, textOf, type El } from "../dom.ts";
import { find, text, unreadable, webUrl, withQuery, type Engine, type Hit } from "./shared.ts";

const marked = (el: El, id: string) => el.attrs["data-test-id"] === id;
const own = (url: string) => /(?:^|\.)ecosia\.org$/u.test(new URL(url).hostname);

/** Ecosia's server-rendered results: `article[data-test-id=organic-result]`, title heading inside the target link. */
export const ecosia: Engine = {
  id: "ecosia",
  endpoint: "https://www.ecosia.org/search",
  tolerantOfCut: true,
  // Ecosia has no freshness filter, so recency is ignored.
  request: (endpoint, query) => ({
    method: "GET",
    url: withQuery(endpoint, { q: query }),
    headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; SyPi search)" },
    body: "",
  }),
  parse(body, engine) {
    const root = parse(body);
    const blocks = find(root, (el) => el.tag === "article" && marked(el, "organic-result"));
    // Neither the results column nor a result block: the firewall page or a changed layout.
    if (blocks.length === 0 && find(root, (el) => marked(el, "mainline")).length === 0)
      throw unreadable(engine);
    const found = blocks.flatMap((block): Hit[] => {
      const heading = find(block, (el) => marked(el, "result-title"))[0];
      let link: El | undefined = heading?.parent;
      while (link && link.tag !== "a") link = link.parent;
      const url = webUrl(link?.attrs["href"]);
      if (!heading || !url || own(url)) return [];
      const description =
        find(block, (el) => marked(el, "web-result-description"))[0] ??
        find(block, (el) => marked(el, "result-description"))[0];
      return [
        {
          title: text(textOf(heading), 512) || url,
          url,
          snippet: description ? text(textOf(description), 512) : "",
          engine,
        },
      ];
    });
    if (blocks.length > 0 && found.length === 0) throw unreadable(engine);
    return found;
  },
};
