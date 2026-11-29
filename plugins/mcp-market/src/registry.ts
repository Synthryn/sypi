import type { Category, Configuration } from "./config.ts";
import { MarketError, type Host } from "./host.ts";
import { categoryOf, CURATED, transportOf, type Launch, type Need, type Server } from "./server.ts";

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(obj) : []);
const str = (value: unknown, max = 400): string =>
  typeof value === "string"
    ? value
        .replace(/\p{Cc}+/gu, " ")
        .trim()
        .slice(0, max)
    : "";

const SAFE_ARG = /^[^\p{Cc}]{1,300}$/u;

function needsOf(entries: Json[], kind: Need["kind"]): Need[] {
  return entries.flatMap((entry) => {
    const name = str(entry["name"], 100);
    return /^[A-Za-z_][A-Za-z0-9_-]{0,99}$/u.test(name)
      ? [
          {
            kind,
            name,
            secret: entry["isSecret"] === true,
            required: entry["isRequired"] === true,
          },
        ]
      : [];
  });
}

function httpLaunch(url: string): { launch?: Launch; blocked: string } {
  if (/[{}]/u.test(url)) return { blocked: "The address has variables to fill in." };
  if (!URL.canParse(url)) return { blocked: "The address is not a URL." };
  const parsed = new URL(url);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback))
    return { blocked: "Only https addresses (or http on this machine) can be installed." };
  if (parsed.username || parsed.password)
    return { blocked: "The address carries credentials; it cannot be installed." };
  return { launch: { kind: "http", url }, blocked: "" };
}

/** The command a registry package asks for, as plain arguments; arguments with no value block it. */
function stdioLaunch(pkg: Json, needs: readonly Need[]): { launch?: Launch; blocked: string } {
  const type = str(pkg["registryType"], 20).toLowerCase();
  const id = str(pkg["identifier"], 200);
  const version = str(pkg["version"], 60);
  const transport = str(obj(pkg["transport"])["type"], 20);
  if (transport !== "" && transport !== "stdio")
    return { blocked: `The package speaks ${transport}, not stdio.` };
  if (!/^[A-Za-z0-9@][\w@./:+-]*$/u.test(id)) return { blocked: "The package name is unusual." };
  const extra: string[] = [];
  for (const argument of list(pkg["packageArguments"])) {
    const value = str(argument["value"], 300);
    const name = str(argument["name"], 100);
    if (value === "" && argument["isRequired"] === true)
      return {
        blocked: `Needs a value for ${name || str(argument["valueHint"], 60) || "an argument"}.`,
      };
    if (value === "") continue;
    if (!SAFE_ARG.test(value) || (name !== "" && !SAFE_ARG.test(name)))
      return { blocked: "An argument has unusual characters." };
    extra.push(...(argument["type"] === "named" && name !== "" ? [name, value] : [value]));
  }
  if (type === "npm")
    return {
      launch: {
        kind: "stdio",
        command: "npx",
        args: ["-y", version ? `${id}@${version}` : id, ...extra],
      },
      blocked: "",
    };
  if (type === "pypi")
    return {
      launch: {
        kind: "stdio",
        command: "uvx",
        args: [version ? `${id}==${version}` : id, ...extra],
      },
      blocked: "",
    };
  if (type === "oci")
    return {
      launch: {
        kind: "stdio",
        command: "docker",
        args: [
          "run",
          "-i",
          "--rm",
          ...needs.filter((need) => need.kind === "env").flatMap((need) => ["-e", need.name]),
          id,
          ...extra,
        ],
      },
      blocked: "",
    };
  return { blocked: `Packages of type ${type || "unknown"} are not supported.` };
}

function installsOf(meta: Json): number | undefined {
  for (const block of Object.values(meta)) {
    const found = obj(block);
    for (const key of ["installCount", "installs", "downloads"]) {
      const value = found[key];
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
    }
  }
  return undefined;
}

/** One entry of a registry's `servers` array (nested `{server, _meta}` or the older flat shape). */
export function serverOf(entry: Json): Server | undefined {
  const server = entry["server"] === undefined ? entry : obj(entry["server"]);
  const meta = obj(entry["_meta"] ?? server["_meta"]);
  const name = str(server["name"], 200);
  if (name === "") return undefined;
  const description = str(server["description"], 500);
  const repository = str(obj(server["repository"])["url"], 300);
  const status = str(
    server["status"] ?? obj(meta["io.modelcontextprotocol.registry/official"])["status"],
    20,
  );
  const remotes = list(server["remotes"]);
  const packages = list(server["packages"]);
  let launch: Launch | undefined;
  let needs: Need[] = [];
  let blocked = "Nothing to install: the entry has no package and no remote.";
  const remote = remotes.find((one) => httpLaunch(str(one["url"], 400)).launch);
  if (remote) {
    launch = httpLaunch(str(remote["url"], 400)).launch;
    needs = needsOf(list(remote["headers"]), "header");
    blocked = "";
  } else {
    for (const pkg of packages) {
      const packageNeeds = needsOf(list(pkg["environmentVariables"]), "env");
      const made = stdioLaunch(pkg, packageNeeds);
      if (made.launch) {
        launch = made.launch;
        needs = packageNeeds;
        blocked = "";
        break;
      }
      blocked = made.blocked;
    }
    if (!launch && remotes[0]) blocked = httpLaunch(str(remotes[0]["url"], 400)).blocked;
  }
  const publisher = name.includes("/") ? name.slice(0, name.indexOf("/")) : "";
  return {
    name,
    title:
      str(server["title"], 80) ||
      (name.split("/").pop() ?? name)
        .replace(/[-_.]+/gu, " ")
        .replace(/^./u, (c) => c.toUpperCase()),
    description,
    publisher: publisher.replace(/^io\.github\./u, "") || "unknown",
    category: categoryOf(`${name.split("/").pop()} ${description}`),
    source: "registry",
    verified: repository !== "" && (status === "" || status === "active"),
    repository,
    installs: installsOf(meta),
    needs,
    launch,
    blocked,
  };
}

/** The servers in a registry response, newest listing of each name first. */
export function parseRegistry(body: string): Server[] {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    throw new MarketError("The registry did not answer with JSON.");
  }
  const seen = new Set<string>();
  const out: Server[] = [];
  for (const entry of list(obj(data)["servers"])) {
    const one = serverOf(entry);
    if (one && !seen.has(one.name)) {
      seen.add(one.name);
      out.push(one);
    }
  }
  return out;
}

export interface Query {
  readonly text: string;
  readonly category: Category | "";
  readonly transport?: "stdio" | "http";
}
export interface Found {
  readonly servers: readonly Server[];
  /** Why the list is not the whole picture: a registry that could not be asked and the like. */
  readonly notices: readonly string[];
  /** Matches before the shown-count cut. */
  readonly total: number;
}

const matches = (server: Server, query: Query, config: Configuration): boolean => {
  if (!config.categories.includes(server.category)) return false;
  if (query.category !== "" && server.category !== query.category) return false;
  if (query.transport && transportOf(server) !== query.transport) return false;
  if (!server.verified && !config.showUnverified) return false;
  const text = query.text.trim().toLowerCase();
  return (
    text === "" ||
    text
      .split(/\s+/u)
      .every((word) =>
        `${server.name} ${server.title} ${server.description} ${server.publisher}`
          .toLowerCase()
          .includes(word),
      )
  );
};

/** The curated list and every registry, filtered; a registry that fails becomes a notice. */
export async function search(
  host: Host,
  occurrenceId: string,
  config: Configuration,
  query: Query,
  limit: number,
): Promise<Found> {
  const all = new Map<string, Server>(CURATED.map((one) => [one.name, one]));
  const notices: string[] = [];
  if (config.useRegistry)
    for (const base of config.registries) {
      const url = new URL("v0.1/servers", base);
      url.searchParams.set("limit", "100");
      if (query.text.trim() !== "") url.searchParams.set("search", query.text.trim().slice(0, 100));
      try {
        for (const one of parseRegistry(await host.get(occurrenceId, config, url.href)))
          if (!all.has(one.name)) all.set(one.name, one);
      } catch (error) {
        if (!(error instanceof MarketError)) throw error;
        notices.push(`${base}: ${error.message}`);
      }
    }
  const hits = [...all.values()].filter((one) => matches(one, query, config));
  // Curated first, then by install count when the registry gives one.
  hits.sort(
    (a, b) =>
      Number(b.source === "curated") - Number(a.source === "curated") ||
      (b.installs ?? -1) - (a.installs ?? -1),
  );
  return { servers: hits.slice(0, limit), notices, total: hits.length };
}

export const categoryLabel = (category: Category): string =>
  category === "ai" ? "AI" : category[0]?.toUpperCase() + category.slice(1);
