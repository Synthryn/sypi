import {
  PROFILE_SECTIONS,
  type ProfileDefinition,
  type ProfileEntry,
  type ProfileSection,
} from "../resolve.ts";
import { compareIds, sameRevision } from "./snapshots.ts";
import type { ProfileRevision } from "./types.ts";

export function currentRevision(
  profiles: ReadonlyMap<string, ProfileEntry>,
  profileId: string,
): ProfileRevision {
  const entry = profiles.get(profileId);
  if (!entry) return { profileId, status: "missing" };
  if (entry.status !== "available") return { profileId, status: entry.status };
  return { profileId, status: "available", revision: entry.definition.revision };
}

export function captureRevisions(
  profiles: ReadonlyMap<string, ProfileEntry>,
  rootProfileId: string,
  rootSections: ProfileDefinition["sections"],
  previous?: ReadonlyMap<string, ProfileRevision>,
  limit = Number.POSITIVE_INFINITY,
): ReadonlyMap<string, ProfileRevision> {
  const revisions = new Map<string, ProfileRevision>();
  const visited = new Set<string>();
  const observe = (profileId: string): ProfileRevision => {
    const existing = revisions.get(profileId);
    if (existing) return existing;
    if (revisions.size >= limit) throw new RangeError("saved projection revision limit");
    const revision = previous?.get(profileId) ?? currentRevision(profiles, profileId);
    revisions.set(profileId, revision);
    return revision;
  };
  const visit = (profileId: string, section: ProfileSection): void => {
    const edge = JSON.stringify([profileId, section]);
    if (visited.has(edge)) return;
    visited.add(edge);
    const revision = observe(profileId);
    if (revision.status !== "available") return;
    const entry = profiles.get(profileId);
    if (entry?.status !== "available") return;
    const definition = entry.definition;
    const current =
      profileId === rootProfileId ? rootSections[section] : definition.sections[section];
    const source = current?.source;
    if (source?.kind === "follow") visit(source.profileId, source.section);
  };
  for (const section of PROFILE_SECTIONS) visit(rootProfileId, section);
  return revisions;
}

export function revisionList(
  revisions: ReadonlyMap<string, ProfileRevision>,
): readonly ProfileRevision[] {
  return Object.freeze(
    [...revisions.values()]
      .toSorted((left, right) => compareIds(left.profileId, right.profileId))
      .map((revision) => Object.freeze({ ...revision })),
  );
}

export function changedRevisions(
  profiles: ReadonlyMap<string, ProfileEntry>,
  revisions: ReadonlyMap<string, ProfileRevision>,
): string[] {
  return [...revisions]
    .filter(
      ([profileId, revision]) => !sameRevision(revision, currentRevision(profiles, profileId)),
    )
    .map(([profileId]) => profileId)
    .toSorted(compareIds);
}
