import type { Check, Hit, PageDocument } from "./types.ts";

declare const document: PageDocument;

/** Rules about the page's outline: title, language, headings, landmarks, tables, meta. */
export const STRUCTURE_RULES: Record<string, Check> = {
  "document-title": () => (document.title.trim() === "" ? [{ el: document.documentElement }] : []),
  "html-has-lang": () => {
    const lang = document.documentElement.getAttribute("lang");
    return lang === null || lang.trim() === "" ? [{ el: document.documentElement }] : [];
  },
  "html-lang-valid": () => {
    const lang = (document.documentElement.getAttribute("lang") ?? "").trim();
    return lang !== "" && !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/iu.test(lang)
      ? [{ el: document.documentElement, detail: `lang="${lang.slice(0, 20)}"` }]
      : [];
  },
  "page-has-h1": (h) =>
    h.find('h1, [role="heading"][aria-level="1"]').length === 0 ? [{ el: document.body }] : [],
  "heading-order": (h) => {
    const out: Hit[] = [];
    let previous = 0;
    for (const el of h.find('h1, h2, h3, h4, h5, h6, [role="heading"]')) {
      const level = /^h[1-6]$/u.test(el.localName)
        ? Number(el.localName.slice(1))
        : Number(el.getAttribute("aria-level") ?? 2);
      if (previous !== 0 && level > previous + 1)
        out.push({ el, detail: `h${previous} then h${level}` });
      previous = level;
    }
    return out;
  },
  "empty-heading": (h) =>
    h
      .find('h1, h2, h3, h4, h5, h6, [role="heading"]')
      .filter((el) => h.name(el) === "")
      .map((el) => ({ el })),
  "landmark-main": (h) =>
    h.find('main, [role="main"]').length === 0 ? [{ el: document.body }] : [],
  "landmark-one-main": (h) => {
    const mains = h.find('main, [role="main"]');
    return mains.length > 1 ? mains.map((el) => ({ el })) : [];
  },
  "duplicate-id": (h) => {
    const seen = new Set<string>();
    const out: Hit[] = [];
    for (const el of h.all) {
      if (el.id === "") continue;
      if (seen.has(el.id)) out.push({ el, detail: `id="${el.id.slice(0, 60)}"` });
      seen.add(el.id);
    }
    return out;
  },
  "meta-viewport": () => {
    const out: Hit[] = [];
    for (const el of Array.from(document.querySelectorAll('meta[name="viewport" i]'))) {
      const content = (el.getAttribute("content") ?? "").toLowerCase();
      const scale = Number(/maximum-scale\s*=\s*([0-9.]+)/u.exec(content)?.[1] ?? 10);
      if (/user-scalable\s*=\s*(no|0)/u.test(content))
        out.push({ el, detail: "user-scalable is off" });
      else if (scale < 2) out.push({ el, detail: `maximum-scale ${scale} stops zooming` });
    }
    return out;
  },
  "meta-refresh": () =>
    Array.from(document.querySelectorAll('meta[http-equiv="refresh" i]'))
      .filter((el) => Number.parseFloat(el.getAttribute("content") ?? "0") > 0)
      .map((el) => ({ el })),
  "table-header": (h) =>
    h
      .find("table")
      .filter(
        (el) =>
          !/^(presentation|none)$/u.test(h.role(el)) &&
          el.querySelectorAll("tr").length > 1 &&
          el.querySelectorAll("th, [role='columnheader'], [role='rowheader']").length === 0,
      )
      .map((el) => ({ el })),
  "deprecated-motion": (h) => h.find("marquee, blink").map((el) => ({ el })),
};
