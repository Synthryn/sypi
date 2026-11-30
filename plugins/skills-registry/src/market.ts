/**
 * The public skills index (the one `npx skills` queries). Verified against the CLI's source
 * (skills@1.9.1, dist/cli.mjs `searchSkillsAPI`) and the live service:
 *   GET <api>search?q=<2+ chars>[&owner=<github owner>]
 *       -> {"skills":[{"id":"owner/repo/skillId","source":"owner/repo","skillId":"…","name":"…","installs":n}]}
 *   GET <api>skills/all-time/<page> | trending/<page>   (the lists skills.sh shows)
 *       -> {"skills":[{"source","skillId","name","installs",["isOfficial"]}],"hasMore","page","total"}
 *   GET <api>download/<owner>/<repo>/<skillId> -> {"files":[{"path","contents"}],"hash"}
 * Everything is untrusted text: control characters are stripped and every field is clipped.
 */
export interface Listing {
  /** `owner/repo` for a GitHub repository, else a host name. */
  readonly source: string;
  readonly skillId: string;
  readonly name: string;
  readonly installs: number;
  readonly official: boolean;
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown, max: number): string =>
  typeof value === "string"
    ? value
        .replace(/\p{Cc}+/gu, " ")
        .trim()
        .slice(0, max)
    : "";
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** A GitHub `owner/repo` pair, the only source this plugin can clone. */
export const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})\/[A-Za-z0-9._-]{1,100}$/u;
const SKILL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;

function listing(entry: unknown): Listing[] {
  const raw = obj(entry);
  const source = text(raw["source"], 120);
  const skillId = text(raw["skillId"], 100);
  if (source === "" || !SKILL_ID.test(skillId)) return [];
  return [
    {
      source,
      skillId,
      name: text(raw["name"], 100) || skillId,
      installs: count(raw["installs"]),
      official: raw["isOfficial"] === true,
    },
  ];
}

/** The `skills` array of a search or list response; a malformed body is an error, a bad entry is skipped. */
export function parseListings(body: string): Listing[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error("The skills index sent something that is not JSON.");
  }
  const skills = obj(parsed)["skills"];
  if (!Array.isArray(skills)) {
    const error = text(obj(parsed)["error"], 200);
    throw new Error(error === "" ? "The skills index answered in an unknown format." : error);
  }
  return skills.slice(0, 100).flatMap(listing);
}

/** The text of a downloaded package's `SKILL.md` and how many files it has, or undefined. */
export function parsePackage(body: string): { skill: string; files: number } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const files = obj(parsed)["files"];
  if (!Array.isArray(files)) return undefined;
  const skill = files.map(obj).find((file) => file["path"] === "SKILL.md");
  return typeof skill?.["contents"] === "string"
    ? { skill: skill["contents"], files: files.length }
    : undefined;
}

export type Browse = "popular" | "trending";
export const LIST_PATH: Record<Browse, string> = {
  popular: "skills/all-time/0",
  trending: "skills/trending/0",
};
/** The index refuses queries under two characters. */
export const MIN_QUERY = 2;
export const searchPath = (query: string): string =>
  `search?${new URLSearchParams({ q: query.trim().slice(0, 100) }).toString()}`;
export const downloadPath = (source: string, skillId: string): string =>
  `download/${source.split("/").map(encodeURIComponent).join("/")}/${encodeURIComponent(skillId)}`;

export const cloneUrl = (repositoryBase: string, source: string): string | undefined =>
  REPOSITORY.test(source) && !source.includes("..") ? `${repositoryBase}${source}.git` : undefined;

export function installs(total: number): string {
  if (total >= 1e6) return `${(total / 1e6).toFixed(1).replace(/\.0$/u, "")}M installs`;
  if (total >= 1e3) return `${(total / 1e3).toFixed(1).replace(/\.0$/u, "")}K installs`;
  return `${total} install${total === 1 ? "" : "s"}`;
}
