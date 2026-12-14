import { decode, parse, textOf, walk, type El } from "../dom.ts";
import { flag, text, webUrl, withQuery, type Engine, type Hit } from "./shared.ts";

/** DuckDuckGo wraps result links in a redirect that carries the real address in `uddg`. */
function unwrap(href: string): string {
  try {
    const url = new URL(decode(href), "https://duckduckgo.com");
    const target = url.searchParams.get("uddg");
    // An ad redirect (`/y.js`) has no `uddg`; it is never a result.
    return target ? webUrl(target) : url.hostname === "duckduckgo.com" ? "" : webUrl(url.href);
  } catch {
    return "";
  }
}
export const duckduckgo: Engine = {
  id: "duckduckgo",
  endpoint: "https://html.duckduckgo.com/html/",
  tolerantOfCut: true,
  request: (endpoint, query, _limit, _params, recency) => ({
    method: "GET",
    url: withQuery(endpoint, { q: query, ...(recency ? { df: recency[0] ?? "" } : {}) }),
    headers: { Accept: "text/html", "User-Agent": "Mozilla/5.0 (compatible; SyPi search)" },
    body: "",
  }),
  parse(body, engine) {
    const found: Hit[] = [];
    const root = parse(body);
    walk(root, (el) => {
      if (el.tag !== "a" || !flag(el, "result__a")) return;
      const url = unwrap(el.attrs["href"] ?? "");
      if (!url) return;
      // The excerpt is the snippet link inside the same result block.
      let block: El | undefined = el.parent;
      while (block && !flag(block, "result")) block = block.parent;
      let snippet = "";
      if (block)
        walk(block, (inner) => {
          if (!snippet && inner.tag === "a" && flag(inner, "result__snippet"))
            snippet = textOf(inner);
        });
      found.push({ title: text(textOf(el), 512) || url, url, snippet: text(snippet, 512), engine });
    });
    if (found.length === 0)
      throw new Error("No results were found; DuckDuckGo may be limiting automated requests");
    return found;
  },
};
