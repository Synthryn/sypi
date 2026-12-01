import type { SypiConfig } from "../../config/schema.ts";
import {
  addressCandidates,
  pathCandidates,
  skillCandidates,
  withAddresses,
  type Candidate,
} from "./providers.ts";
import { skillRoots } from "./shell.ts";
import type { ComposerSources } from "./sources.ts";

/** The rows of the `@` (files, then addresses) or `$` (skills) popover for the typed text. */
export async function loadCandidates(input: {
  readonly kind: "file" | "skill";
  readonly typed: string;
  readonly workspace: string;
  readonly config: SypiConfig["composer"];
  readonly sources: ComposerSources;
  /** Whether `addresses.complete` is on. */
  readonly complete: boolean;
  readonly abort: AbortController;
}): Promise<Candidate[]> {
  const { kind, typed, workspace, config, sources, abort } = input;
  if (kind === "skill")
    return skillCandidates(
      await sources.skills(workspace, skillRoots(config.skillRoots), abort.signal),
      typed,
      config,
    );
  const paths = pathCandidates(await sources.paths(workspace, abort.signal), typed, config);
  // Addresses need the runtime to list their ids; without one they are not offered.
  if (!input.complete || sources.addresses === undefined) return paths;
  const slash = typed.indexOf("/");
  const listing = await sources
    .addresses(slash < 0 ? "" : typed.slice(0, slash), abort.signal)
    .catch(() => undefined);
  return listing === undefined
    ? paths
    : withAddresses(paths, addressCandidates(typed, listing, config), typed);
}
