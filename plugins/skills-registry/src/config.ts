export interface Configuration {
  /** Places `/skills search` looks in: git URLs and folders, each holding SKILL.md packages. */
  readonly sources: readonly string[];
  /** Where skills are installed: absolute, `~/…`, or relative to the workspace. */
  readonly skillsDirectory: string;
  /** Replaces `ssh -o BatchMode=yes` for git over ssh, e.g. to name a key. */
  readonly sshCommand: string | undefined;
}

export const DEFAULT_DIRECTORY = ".agents/skills";

const bad = (what: string): never => {
  throw new Error(`Invalid skills-registry settings: ${what}`);
};

/** `null` (nothing configured) gives the defaults: no search sources, `.agents/skills`. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) {
    return { sources: [], skillsDirectory: DEFAULT_DIRECTORY, sshCommand: undefined };
  }
  if (typeof value !== "object" || Array.isArray(value)) bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input))
    if (!["sources", "skillsDirectory", "sshCommand"].includes(key)) bad(`unknown field ${key}`);
  const sources = input["sources"] ?? [];
  if (
    !Array.isArray(sources) ||
    sources.length > 16 ||
    !sources.every((item) => typeof item === "string" && item.length > 0 && item.length <= 512)
  )
    bad("sources must be up to 16 git URLs or folders");
  const directory = input["skillsDirectory"] ?? DEFAULT_DIRECTORY;
  if (typeof directory !== "string" || directory === "" || directory.length > 512)
    bad("skillsDirectory must be a folder path");
  const ssh = input["sshCommand"];
  if (ssh !== undefined && (typeof ssh !== "string" || ssh.length > 512))
    bad("sshCommand must be text");
  return {
    sources: sources as string[],
    skillsDirectory: directory as string,
    sshCommand: ssh as string | undefined,
  };
}
