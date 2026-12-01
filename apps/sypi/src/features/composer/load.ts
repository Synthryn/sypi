import type { SypiConfig } from "../../config/schema.ts";
import { pathCandidates, skillCandidates, type Candidate } from "./providers.ts";
import { skillRoots } from "./shell.ts";
import type { ComposerSources } from "./sources.ts";

/** The rows of the `@` (files) or `$` (skills) popover for the typed text. */
export async function loadCandidates(input: {
  readonly kind: "file" | "skill";
  readonly typed: string;
  readonly workspace: string;
  readonly config: SypiConfig["composer"];
  readonly sources: ComposerSources;
  readonly abort: AbortController;
}): Promise<Candidate[]> {
  const { kind, typed, workspace, config, sources, abort } = input;
  if (kind === "skill")
    return skillCandidates(
      await sources.skills(workspace, skillRoots(config.skillRoots), abort.signal),
      typed,
      config,
    );
  return pathCandidates(await sources.paths(workspace, abort.signal), typed, config);
}
