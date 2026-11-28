export interface Source {
  /** The number citations use, from 1, in the order sources were first met. */
  readonly n: number;
  readonly url: string;
  readonly title: string;
  readonly quote: string;
}

const TRACKING = /^(utm_|fbclid$|gclid$|mc_|ref$|ref_src$|igshid$|yclid$)/u;

/** The key two links to the same page share: no fragment, tracking, `www.`, default port or trailing slash. */
export function normalizeUrl(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const params = [...url.searchParams].filter(([name]) => !TRACKING.test(name.toLowerCase()));
  params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = new URLSearchParams(params).toString();
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/u, "") : "";
  const host = url.hostname.toLowerCase().replace(/^www\./u, "");
  const port = url.port === "" ? "" : `:${url.port}`;
  return `${host}${port}${path}${query === "" ? "" : `?${query}`}`;
}

/** The link as shown: tracking parameters and the fragment removed, everything else as written. */
function tidy(raw: string): string {
  const url = new URL(raw.trim());
  const kept = [...url.searchParams].filter(([name]) => !TRACKING.test(name.toLowerCase()));
  url.search = new URLSearchParams(kept).toString();
  url.hash = "";
  return url.toString();
}

const clip = (text: string, size: number) =>
  text.length > size ? `${text.slice(0, size - 1)}…` : text;

/** Sources numbered in the order they are added; the same page added again keeps its number. */
export class SourceIndex {
  private readonly byKey = new Map<string, Source>();
  constructor(private readonly max: number) {}

  /** The citation number for the page, or undefined when it is not a web link or the index is full. */
  add(url: string, title: string, quote: string): number | undefined {
    const key = normalizeUrl(url);
    if (key === undefined) return undefined;
    const known = this.byKey.get(key);
    if (known) {
      // The first words win, but a page first met without a title takes the next one.
      if (known.title === "" && title.trim() !== "")
        this.byKey.set(key, { ...known, title: clip(title.trim(), 200) });
      return known.n;
    }
    if (this.byKey.size >= this.max) return undefined;
    const n = this.byKey.size + 1;
    this.byKey.set(key, {
      n,
      url: tidy(url),
      title: clip(title.trim(), 200),
      quote: clip(quote.trim(), 240),
    });
    return n;
  }

  list(): Source[] {
    return [...this.byKey.values()];
  }
}

const CITATION = /( ?)\[(\d+(?:\s*,\s*\d+)*)\](?!\()/gu;

/** Rewrites every `[n]` / `[n, m]` through `resolve`; a number it cannot resolve is dropped. */
export function rewriteCitations(text: string, resolve: (n: number) => number | undefined): string {
  return text.replace(CITATION, (_, space: string, list: string) => {
    const numbers = [
      ...new Set(
        list
          .split(",")
          .map((part) => resolve(Number(part)))
          .filter((n): n is number => n !== undefined),
      ),
    ].toSorted((a, b) => a - b);
    return numbers.length === 0 ? "" : `${space}[${numbers.join(", ")}]`;
  });
}
