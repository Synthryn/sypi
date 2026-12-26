import { isPluginHostId } from "@synthryn/sypi/sdk/host";

/** A consented endpoint: the folder prefix (or exact URL) one GET may reach. */
interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: string;
  readonly url: string;
}

export interface Configuration {
  /** Places `/skills search` looks in: git URLs and folders, each holding SKILL.md packages. */
  readonly sources: readonly string[];
  /** Where skills are installed: absolute, `~/…`, or relative to the workspace. */
  readonly skillsDirectory: string;
  /** Replaces `ssh -o BatchMode=yes` for git over ssh, e.g. to name a key. */
  readonly sshCommand: string | undefined;
  /** Read the user's own git configuration (credential helpers) while cloning. */
  readonly gitCredentials: boolean;
  /** Consented GET destinations, written by the guided setup; the marketplace needs one covering `marketUrl`. */
  readonly destinations: readonly Destination[];
  /** The skills index API root (`GET <marketUrl>search?q=…`). */
  readonly marketUrl: string;
  /** Where a marketplace skill's `owner/repo` is cloned from: `<repositoryBase><owner/repo>.git`. */
  readonly repositoryBase: string;
  /** Marketplace results the panel lists. */
  readonly resultsShown: number;
  /** Adds a names-only line of the installed skills to each request; off unless chosen. */
  readonly listSkills: boolean;
}

const DEFAULT_MARKET = "https://skills.sh/api/";
const DEFAULT_REPOSITORIES = "https://github.com/";
export const MARKET_SETUP =
  `The marketplace is not connected. Run the palette action “Connect an HTTP API” for ${DEFAULT_MARKET} ` +
  '(no token needed), or list a consented GET destination under "destinations" in the package settings.';

const DEFAULT_DIRECTORY = ".agents/skills";

const bad = (what: string): never => {
  throw new Error(`Invalid skills-registry settings: ${what}`);
};

const baseOf = (value: unknown, what: string, schemes: RegExp): string => {
  if (
    typeof value !== "string" ||
    !schemes.test(value) ||
    /[?#\s]/u.test(value) ||
    value.length > 300
  )
    bad(`${what} must be an address without a query`);
  return `${(value as string).replace(/\/+$/u, "")}/`;
};

function destinationOf(entry: unknown): Destination {
  if (!entry || typeof entry !== "object" || Array.isArray(entry))
    return bad("a destination must be an object");
  const { destinationId, destinationRevision, method, url } = entry as Record<string, unknown>;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad("a destination needs destinationId and destinationRevision");
  if (typeof method !== "string") bad("a destination needs a method");
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
    bad("a destination url must be an http(s) URL");
  return {
    destinationId: String(destinationId),
    destinationRevision: String(destinationRevision),
    method: String(method),
    url: String(url),
  };
}

const KNOWN = [
  "sources",
  "skillsDirectory",
  "sshCommand",
  "gitCredentials",
  "destinations",
  "marketUrl",
  "repositoryBase",
  "resultsShown",
  "listSkills",
];

/** `null` (nothing configured) gives the defaults: no search sources, `.agents/skills`, no marketplace destination. */
export function configuration(value: unknown): Configuration {
  const input = value ?? {};
  if (typeof input !== "object" || Array.isArray(input)) bad("expected an object");
  const settings = input as Record<string, unknown>;
  for (const key of Object.keys(settings)) if (!KNOWN.includes(key)) bad(`unknown field ${key}`);
  const sources = settings["sources"] ?? [];
  if (
    !Array.isArray(sources) ||
    sources.length > 16 ||
    !sources.every((item) => typeof item === "string" && item.length > 0 && item.length <= 512)
  )
    bad("sources must be up to 16 git URLs or folders");
  const directory = settings["skillsDirectory"] ?? DEFAULT_DIRECTORY;
  if (typeof directory !== "string" || directory === "" || directory.length > 512)
    bad("skillsDirectory must be a folder path");
  const ssh = settings["sshCommand"];
  if (ssh !== undefined && (typeof ssh !== "string" || ssh.length > 512))
    bad("sshCommand must be text");
  const listed = settings["destinations"] ?? [];
  if (!Array.isArray(listed) || listed.length > 64) bad("destinations must be a list");
  const shown = settings["resultsShown"] ?? 8;
  if (typeof shown !== "number" || !Number.isSafeInteger(shown) || shown < 1 || shown > 20)
    bad("resultsShown must be a whole number from 1 to 20");
  const gitCredentials = settings["gitCredentials"] ?? false;
  if (typeof gitCredentials !== "boolean") bad("gitCredentials must be true or false");
  const listSkills = settings["listSkills"] ?? false;
  if (typeof listSkills !== "boolean") bad("listSkills must be true or false");
  return {
    sources: sources as string[],
    skillsDirectory: directory as string,
    sshCommand: ssh as string | undefined,
    gitCredentials: gitCredentials as boolean,
    destinations: (listed as unknown[]).map(destinationOf),
    marketUrl: baseOf(settings["marketUrl"] ?? DEFAULT_MARKET, "marketUrl", /^https?:\/\//iu),
    repositoryBase: baseOf(
      settings["repositoryBase"] ?? DEFAULT_REPOSITORIES,
      "repositoryBase",
      /^(?:https:\/\/|file:\/\/\/)/iu,
    ),
    resultsShown: shown as number,
    listSkills: listSkills as boolean,
  };
}
