import type { SypiConfig } from "../../config/schema.ts";
import { argumentCandidates, type ArgumentKind } from "./arguments.ts";
import { modelCandidates } from "./helper-models.ts";
import { pathCandidates, skillCandidates, type Candidate, type ProviderKind } from "./providers.ts";
import { referenceCandidates } from "./references.ts";
import { skillRoots } from "./shell.ts";
import type { ComposerSources } from "./sources.ts";

/** The rows of the `@` (files), `$` (skills), `#` (references) or command-argument popover for the typed text. */
export async function loadCandidates(input: {
  readonly kind: Exclude<ProviderKind, "slash">;
  readonly typed: string;
  readonly argument?: ArgumentKind | undefined;
  readonly workspace: string;
  readonly config: SypiConfig["composer"];
  readonly sources: ComposerSources;
  readonly sessionId: string;
  readonly abort: AbortController;
}): Promise<Candidate[]> {
  const { kind, typed, workspace, config, sources, abort, sessionId } = input;
  if (kind === "model") {
    const helper = sources.helperModels;
    if (helper === undefined) return [];
    return modelCandidates(
      await helper.list(abort.signal),
      new Set(helper.approvedKeys(sessionId)),
      typed,
      config,
    );
  }
  if (kind === "skill")
    return skillCandidates(
      await sources.skills(workspace, skillRoots(config.skillRoots), abort.signal),
      typed,
      config,
    );
  if (kind === "ref")
    return referenceCandidates((await sources.references?.(abort.signal)) ?? [], typed, config);
  if (kind === "argument" && input.argument !== undefined) {
    const values =
      input.argument === "folder"
        ? (await sources.paths(workspace, abort.signal))
            .filter((path) => path.endsWith("/"))
            .map((value) => ({ value, detail: "" }))
        : ((await sources.values?.(input.argument, abort.signal)) ?? []);
    return argumentCandidates(input.argument, values, typed, config);
  }
  return pathCandidates(await sources.paths(workspace, abort.signal), typed, config);
}
