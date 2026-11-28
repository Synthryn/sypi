import { json, type Advisory } from "./parse.ts";

/** Advisories by package name. */
export type Advisories = ReadonlyMap<string, readonly Advisory[]>;

export const SEVERITIES = ["critical", "high", "moderate", "low", "info"] as const;
/** Lower is worse. */
export const severityRank = (severity: string): number => {
  const at = SEVERITIES.indexOf(severity.toLowerCase() as (typeof SEVERITIES)[number]);
  return at < 0 ? SEVERITIES.length : at;
};

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function add(found: Map<string, Advisory[]>, name: string, advisory: Advisory) {
  const list = found.get(name) ?? [];
  if (
    name === "" ||
    list.some((known) => known.url === advisory.url && known.title === advisory.title)
  )
    return;
  found.set(name, [...list, advisory]);
}

const advisory = (info: Record<string, unknown>): Advisory => ({
  severity: text(info["severity"]).toLowerCase() || "unknown",
  title: text(info["title"]).slice(0, 160),
  url: text(info["url"]),
});

/** `npm audit --json`: `{ vulnerabilities: { name: { severity, via: [string | { title, url, severity }] } } }`. */
export function parseNpmAudit(output: string): Advisories | undefined {
  const parsed = json(output);
  if (parsed === undefined) return undefined;
  const found = new Map<string, Advisory[]>();
  for (const [name, value] of Object.entries(record(record(parsed)["vulnerabilities"]))) {
    const info = record(value);
    const via = Array.isArray(info["via"]) ? (info["via"] as unknown[]) : [];
    const own = via.filter((item) => typeof item === "object");
    if (own.length === 0)
      add(found, name, {
        severity: text(info["severity"]).toLowerCase() || "unknown",
        title: `through ${via.filter((item) => typeof item === "string").join(", ")}`.slice(0, 160),
        url: "",
      });
    for (const item of own) add(found, name, advisory(record(item)));
  }
  return found;
}

/** `pnpm audit --json`: `{ advisories: { id: { module_name, severity, title, url } } }`. */
export function parsePnpmAudit(output: string): Advisories | undefined {
  const parsed = json(output);
  if (parsed === undefined) return undefined;
  const found = new Map<string, Advisory[]>();
  for (const value of Object.values(record(record(parsed)["advisories"])))
    add(found, text(record(value)["module_name"]), advisory(record(value)));
  return found;
}

/** `yarn audit --json` (classic): one `auditAdvisory` line per advisory. */
export function parseYarnAudit(output: string): Advisories | undefined {
  const found = new Map<string, Advisory[]>();
  let any = false;
  for (const line of output.split("\n")) {
    const parsed = json(line.trim());
    if (parsed === undefined) continue;
    any = true;
    const row = record(parsed);
    if (row["type"] !== "auditAdvisory") continue;
    const info = record(record(row["data"])["advisory"]);
    add(found, text(info["module_name"]), advisory(info));
  }
  return any || output.trim() === "" ? found : undefined;
}

/** `cargo audit --json`: `{ vulnerabilities: { list: [{ advisory: { id, title, url }, package: { name } }] } }`. */
export function parseCargoAudit(output: string): Advisories | undefined {
  const parsed = json(output);
  if (parsed === undefined) return undefined;
  const found = new Map<string, Advisory[]>();
  const list = record(record(parsed)["vulnerabilities"])["list"];
  for (const value of Array.isArray(list) ? (list as unknown[]) : []) {
    const info = record(record(value)["advisory"]);
    const id = text(info["id"]);
    add(found, text(record(record(value)["package"])["name"]), {
      severity: text(info["severity"]).toLowerCase() || "unknown",
      title: `${id} ${text(info["title"])}`.trim().slice(0, 160),
      url: text(info["url"]) || (id === "" ? "" : `https://rustsec.org/advisories/${id}`),
    });
  }
  return found;
}
