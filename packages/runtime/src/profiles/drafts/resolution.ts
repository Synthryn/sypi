import { normalizeSidebarRailWidths, validateSidebarLayout } from "../appearance-settings.ts";
import { isPluginSlotSelections } from "../../../../protocol/src/plugin-customization-contract.ts";
import {
  resolveProfile,
  type ProfileDefinition,
  type ProfileDraft,
  type ProfileEntry,
  type ResolutionInput,
  type ResolvedProfile,
  type SectionDefinition,
} from "../resolve.ts";
import { frozenCopy, markDraftProvenance } from "./snapshots.ts";

/** The immutable configuration a draft resolution reads; the catalog supplies it per call because bindings change. */
export interface ResolutionContext {
  readonly schemas: ResolutionInput["schemas"];
  readonly builtin: ResolutionInput["builtin"];
  readonly bindings: ResolutionInput["bindings"];
  readonly configured: ResolutionInput["configured"];
}

function assertSidebarLayer(value: unknown): void {
  const result = validateSidebarLayout(normalizeSidebarRailWidths(value));
  if (result.status === "invalid") throw new TypeError(result.reason);
}

export function assertPluginLayoutLayers(appearance: SectionDefinition | undefined): void {
  for (const value of [
    appearance?.local?.["hostLayout"],
    appearance?.source?.kind === "snapshot"
      ? appearance.source.section.values["hostLayout"]
      : undefined,
  ]) {
    if (value !== undefined && !isPluginSlotSelections(value))
      throw new TypeError("invalid plugin layout");
  }
}

export function resolveDraftProfile(
  ctx: ResolutionContext,
  profileId: string,
  draft: ProfileDraft | undefined,
  profiles: ReadonlyMap<string, ProfileEntry>,
  unavailableBindings: "refuse" | "omit" = "refuse",
): ResolvedProfile {
  const entryForSidebar = profiles.get(profileId);
  if (entryForSidebar?.status === "available") {
    assertSidebarLayers(
      ctx,
      profileId,
      draft?.sections ?? entryForSidebar.definition.sections,
      profiles,
    );
  }
  const input: Omit<ResolutionInput, "draft"> = {
    profileId,
    profiles,
    schemas: ctx.schemas,
    builtin: ctx.builtin,
    bindings: ctx.bindings,
    unavailableBindings,
    ...(ctx.configured === undefined ? {} : { configured: ctx.configured }),
  };
  if (!draft) {
    const resolved = resolveProfile(input);
    const checked = validateSidebarLayout(resolved.sections.appearance.values["sidebar"]);
    if (checked.status === "invalid") throw new TypeError(checked.reason);
    return resolved;
  }
  const entry = profiles.get(profileId);
  if (entry?.status !== "available") return resolveProfile({ ...input, draft });

  const candidate = frozenCopy({
    ...entry.definition,
    revision: draft.revision,
    sections: draft.sections,
  });
  const candidateProfiles = new Map(profiles);
  candidateProfiles.set(profileId, { status: "available", definition: candidate });
  try {
    // Draft edits must name configured bindings; only the saved fallback may omit them.
    const resolved = resolveProfile({
      ...input,
      profiles: candidateProfiles,
      unavailableBindings: "refuse",
    });
    const checked = validateSidebarLayout(resolved.sections.appearance.values["sidebar"]);
    if (checked.status === "invalid") throw new TypeError(checked.reason);
    return markDraftProvenance(resolved, profileId, draft.revision);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    const saved = resolveProfile(input);
    return Object.freeze({ ...saved, draftError: error.message });
  }
}

export function assertSidebarLayers(
  ctx: ResolutionContext,
  profileId: string,
  sections: ProfileDefinition["sections"],
  profiles: ReadonlyMap<string, ProfileEntry>,
): void {
  assertSidebarLayer(ctx.builtin.sections.appearance["sidebar"]);
  assertSidebarLayer(ctx.configured?.sections.appearance?.["sidebar"]);
  const visited = new Set<string>();
  const visit = (id: string, current: ProfileDefinition["sections"]): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const appearance = current.appearance;
    assertSidebarLayer(appearance?.local?.["sidebar"]);
    if (appearance?.source?.kind === "snapshot")
      assertSidebarLayer(appearance.source.section.values["sidebar"]);
    if (appearance?.source?.kind === "follow") {
      const source = profiles.get(appearance.source.profileId);
      if (source?.status === "available")
        visit(appearance.source.profileId, source.definition.sections);
    }
  };
  visit(profileId, sections);
}
