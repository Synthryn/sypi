import type { Cache } from "./cache.ts";
import type { Configuration, Registries } from "./config.ts";
import { DocsError, type Host, type Page } from "./host.ts";
import { htmlToMarkdown } from "./html.ts";
import type { Ecosystem } from "./manifests.ts";
import type { Doc } from "./sections.ts";

export interface Fetched {
  readonly docs: Doc[];
  /** The version the registry answered for (what was asked, or its newest). */
  readonly version: string;
  readonly notes: string[];
  /** Every page came from the cache. */
  readonly cached: boolean;
}
export interface Context {
  readonly host: Host;
  readonly cache: Cache;
  readonly occurrenceId: string;
  readonly config: Configuration;
  /** Skip the cache and fetch again. */
  readonly refresh: boolean;
}

/** The string value of `key`, from JSON that may have been cut off before it ends. */
export function jsonString(body: string, key: string): string | undefined {
  try {
    const whole: unknown = JSON.parse(body);
    const field = (from: unknown): unknown =>
      typeof from === "object" && from !== null ? Reflect.get(from, key) : undefined;
    const value =
      field(whole) ??
      (typeof whole === "object" && whole !== null ? field(Reflect.get(whole, "info")) : undefined);
    return typeof value === "string" ? value : undefined;
  } catch {
    const start = new RegExp(`"${key}"\\s*:\\s*"`, "u").exec(body);
    if (!start) return undefined;
    let out = "";
    for (let at = start.index + start[0].length; at < body.length; at++) {
      const char = body[at] as string;
      if (char === '"') return out;
      if (char !== "\\") {
        out += char;
        continue;
      }
      const next = body[++at] ?? "";
      const escapes: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };
      if (next === "u") {
        const code = parseInt(body.slice(at + 1, at + 5), 16);
        if (Number.isNaN(code)) break;
        out += String.fromCharCode(code);
        at += 4;
      } else out += escapes[next] ?? next;
    }
    return out;
  }
}

/** One registry page: from the cache while fresh, else through the host. Failures are returned, not thrown, so other pages can still answer. */
class Pages {
  cached = true;
  readonly notes: string[] = [];
  firstError: DocsError | undefined;
  readonly registries: Registries;
  constructor(private readonly ctx: Context) {
    this.registries = ctx.config.registries;
  }

  async get(url: string): Promise<Page | undefined> {
    const { cache, config, host, occurrenceId, refresh } = this.ctx;
    const hit = refresh ? undefined : cache.get(url, config.cacheTtlHours * 3_600_000);
    if (hit) return { ...hit, contentType: "" };
    try {
      const page = await host.get(occurrenceId, config, url);
      if (page.status !== 200) {
        this.notes.push(`${url}: HTTP ${page.status}`);
        return undefined;
      }
      this.cached = false;
      cache.put(
        url,
        { status: page.status, body: page.body, truncated: page.truncated },
        { maxBytes: config.cacheMaxBytes, maxEntries: config.cacheMaxEntries },
      );
      return page;
    } catch (error) {
      if (!(error instanceof DocsError)) throw error;
      this.firstError ??= error;
      this.notes.push(error.message);
      return undefined;
    }
  }
}

const doc = (
  id: string,
  label: string,
  language: string,
  text: string,
  origin: string,
  page: Page,
): Doc[] =>
  text.trim() === "" ? [] : [{ id, label, language, text, origin, truncated: page.truncated }];

async function npm(pages: Pages, name: string, version: string, types: boolean) {
  const { npm: registry, files } = pages.registries;
  const meta = await pages.get(`${registry}${name}/${version || "latest"}`);
  const info = (key: string) => (meta ? (jsonString(meta.body, key) ?? "") : "");
  const actual = info("version") || version || "latest";
  const docs: Doc[] = [];
  const readmeUrl = `${files}${name}@${actual}/README.md`;
  const readme = await pages.get(readmeUrl);
  if (readme) docs.push(...doc("readme", "README", "markdown", readme.body, readmeUrl, readme));
  else if (meta && info("readme") !== "")
    docs.push(
      ...doc("readme", "README", "markdown", info("readme"), `${registry}${name}/${actual}`, meta),
    );
  const typesPath = (info("types") || info("typings")).replace(/^\.\//u, "");
  if (types && typesPath !== "") {
    const url = `${files}${name}@${actual}/${typesPath}`;
    const page = await pages.get(url);
    if (page) docs.push(...doc("types", "Type declarations", "ts", page.body, url, page));
  }
  if (docs.length === 0 && meta && info("description") !== "")
    docs.push(
      ...doc(
        "about",
        "About",
        "markdown",
        [`${name} ${actual}`, info("description"), info("homepage")].filter(Boolean).join("\n\n"),
        `${registry}${name}/${actual}`,
        meta,
      ),
    );
  return { docs, version: actual === "latest" ? "" : actual };
}

async function pypi(pages: Pages, name: string, version: string) {
  const url = `${pages.registries.pypi}${name}/${version === "" ? "" : `${version}/`}json`;
  const page = await pages.get(url);
  if (!page) return { docs: [], version };
  const description = jsonString(page.body, "description") ?? "";
  const summary = jsonString(page.body, "summary") ?? "";
  const actual = jsonString(page.body, "version") ?? version;
  const text = description.trim() === "" ? summary : description;
  return { docs: doc("readme", "Description", "markdown", text, url, page), version: actual };
}

async function cargo(pages: Pages, name: string, version: string) {
  const url = `${pages.registries.docsrs}${name}/${version || "latest"}/${name.replace(/-/gu, "_")}/`;
  const page = await pages.get(url);
  return {
    docs: page ? doc("docsrs", "docs.rs", "markdown", htmlToMarkdown(page.body), url, page) : [],
    version,
  };
}

async function go(pages: Pages, name: string, version: string) {
  const url = `${pages.registries.go}${name}${version === "" ? "" : `@${version}`}`;
  const page = await pages.get(url);
  return {
    docs: page
      ? doc("pkgsite", "pkg.go.dev", "markdown", htmlToMarkdown(page.body), url, page)
      : [],
    version,
  };
}

/** The documentation the public registries hold for a package; nothing is fetched that the consented destinations do not cover. */
export async function fetchDocs(
  ctx: Context,
  ecosystem: Ecosystem,
  name: string,
  version: string,
  includeTypes: boolean,
): Promise<Fetched> {
  const pages = new Pages(ctx);
  const found =
    ecosystem === "npm"
      ? await npm(pages, name, version, includeTypes)
      : ecosystem === "pypi"
        ? await pypi(pages, name, version)
        : ecosystem === "cargo"
          ? await cargo(pages, name, version)
          : await go(pages, name, version);
  if (found.docs.length === 0)
    throw new DocsError(
      `No documentation for ${name} from the registries. ${pages.notes.slice(0, 3).join(" ")}`.trim(),
    );
  const truncated = found.docs.some((entry) => entry.truncated);
  return {
    docs: found.docs,
    version: found.version,
    cached: pages.cached,
    notes: truncated
      ? [
          "A page was cut at the destination's response cap; raise “Response cap” on its destination (up to 48 KB) for the rest.",
        ]
      : [],
  };
}
