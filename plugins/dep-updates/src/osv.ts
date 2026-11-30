import { kevSetup, vulnSetup, type Configuration } from "./config.ts";
import { severityOf, type Level } from "./cvss.ts";
import type { Pkg } from "./lockfiles.ts";
import { destinationFor, type Effect } from "./registry.ts";

/** Queries per `querybatch` call (OSV allows 1000; a small batch keeps each answer under a response cap). */
const BATCH = 200;
/** Pages of one package followed at most (`next_page_token`). */
const PAGES = 20;
const PARALLEL = 4;

/** What a person can act on: the setup to run, or what the server said. */
export class OsvError extends Error {}

/** One advisory as OSV describes it. */
export interface Detail {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly summary: string;
  readonly level: Level;
  readonly score: number | undefined;
  /** Fixed versions OSV lists for the package it was asked about. */
  readonly fixed: readonly string[];
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** Sends one request through the consented destination that covers it. */
async function send(
  effect: Effect,
  config: Configuration,
  method: "GET" | "POST",
  url: string,
  setup: string,
  payload?: unknown,
): Promise<{ text: string; truncated: boolean }> {
  const destination = destinationFor(config, method, url);
  if (!destination) throw new OsvError(setup);
  const value = record(
    await effect(
      {
        kind: "network.request",
        destinationId: destination.destinationId,
        destinationRevision: destination.destinationRevision,
        method,
        url,
        headers: {
          Accept: "application/json",
          "User-Agent": "sypi-dep-updates",
          ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: payload === undefined ? "" : JSON.stringify(payload),
      },
      config.timeoutSeconds * 1000,
    ).catch((error: unknown) => {
      throw new OsvError(`Network request refused or failed: ${String(error).slice(0, 200)}`);
    }),
  );
  const status = value["statusCode"];
  if (typeof status !== "number") throw new OsvError("Invalid network response");
  if (typeof value["bodyWithheld"] === "string")
    throw new OsvError(`The host withheld the response body (${value["bodyWithheld"]}).`);
  if (status < 200 || status >= 300) throw new OsvError(`${new URL(url).host} answered ${status}`);
  return {
    text: typeof value["body"] === "string" ? value["body"] : "",
    truncated: value["truncated"] === true,
  };
}

/** The ids OSV lists per package (by position), following each package's pages. */
export async function queryBatch(
  effect: Effect,
  config: Configuration,
  packages: readonly Pkg[],
  signal?: AbortSignal,
): Promise<Set<string>[]> {
  const ids = packages.map(() => new Set<string>());
  let pending = packages.map((_, at) => ({ at, token: "" }));
  for (let page = 0; pending.length > 0; page++) {
    if (page >= PAGES)
      throw new OsvError(`OSV listed more than ${PAGES} pages of advisories for one package.`);
    const next: typeof pending = [];
    for (let from = 0; from < pending.length; from += BATCH) {
      if (signal?.aborted) throw new OsvError("Cancelled");
      const chunk = pending.slice(from, from + BATCH);
      const { text, truncated } = await send(
        effect,
        config,
        "POST",
        `${config.osvUrl}querybatch`,
        vulnSetup(config),
        {
          queries: chunk.map(({ at, token }) => ({
            package: { ecosystem: packages[at]?.ecosystem, name: packages[at]?.name },
            version: packages[at]?.version,
            ...(token === "" ? {} : { page_token: token }),
          })),
        },
      );
      let results: unknown[] = [];
      try {
        results = JSON.parse(text).results;
      } catch {
        // Reported below.
      }
      if (!Array.isArray(results) || results.length !== chunk.length)
        throw new OsvError(
          truncated
            ? "OSV's answer was cut at the destination's response size cap; raise it or lower vulnPackages."
            : "OSV gave an unreadable batch answer.",
        );
      results.forEach((result, index) => {
        const entry = chunk[index];
        if (!entry) return;
        const answer = record(result);
        for (const vuln of Array.isArray(answer["vulns"]) ? answer["vulns"] : []) {
          const id = record(vuln)["id"];
          if (typeof id === "string") ids[entry.at]?.add(id);
        }
        const token = answer["next_page_token"];
        if (typeof token === "string" && token !== "") next.push({ at: entry.at, token });
      });
    }
    pending = next;
  }
  return ids;
}

/** One advisory as OSV serves it. */
export async function advisoryOf(
  effect: Effect,
  config: Configuration,
  id: string,
): Promise<Record<string, unknown>> {
  const { text } = await send(
    effect,
    config,
    "GET",
    `${config.osvUrl}vulns/${encodeURIComponent(id)}`,
    vulnSetup(config),
  );
  return record(JSON.parse(text));
}

/** An advisory's facts for one package: the fixed versions are those OSV lists for that package. */
export function describe(raw: Record<string, unknown>, id: string, pkg: Pkg): Detail {
  const fixed = new Set<string>();
  for (const affected of Array.isArray(raw["affected"]) ? raw["affected"] : []) {
    const entry = record(affected);
    const target = record(entry["package"]);
    if (target["name"] !== pkg.name || target["ecosystem"] !== pkg.ecosystem) continue;
    for (const range of Array.isArray(entry["ranges"]) ? entry["ranges"] : [])
      for (const event of Array.isArray(record(range)["events"])
        ? (record(range)["events"] as unknown[])
        : []) {
        const version = record(event)["fixed"];
        if (typeof version === "string") fixed.add(version);
      }
  }
  return {
    id,
    aliases: strings(raw["aliases"]).filter((alias) => alias !== id),
    summary: typeof raw["summary"] === "string" ? raw["summary"] : "",
    ...severityOf(raw),
    fixed: [...fixed],
  };
}

/** Runs `work` over `items`, a few at a time. */
export async function pool<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      while (next < items.length) {
        const at = next++;
        out[at] = await work(items[at] as T);
      }
    }),
  );
  return out;
}

/** The CVE ids on CISA's known-exploited list. Read as text: a feed cut at the size cap still yields its leading entries. */
export async function kevIds(
  effect: Effect,
  config: Configuration,
): Promise<{ ids: Set<string>; truncated: boolean }> {
  const { text, truncated } = await send(effect, config, "GET", config.kevUrl, kevSetup(config));
  const ids = new Set(
    [...text.matchAll(/"cveID"\s*:\s*"(CVE-\d{4}-\d+)"/gu)].map((match) => match[1] as string),
  );
  if (ids.size === 0) throw new OsvError("The CISA feed held no CVE ids.");
  return { ids, truncated };
}
