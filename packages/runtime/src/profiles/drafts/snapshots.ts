import { type FieldProvenance, type ResolvedProfile, type ResolvedSection } from "../resolve.ts";
import { type ProfileRevision } from "./types.ts";

export function clone<T>(value: T, active = new Set<object>()): T {
  if (Array.isArray(value)) {
    if (active.has(value)) throw new TypeError("cyclic profile data");
    active.add(value);
    const result = value.map((item: unknown) => clone(item, active));
    active.delete(value);
    return result as T;
  }
  if (value === null || typeof value !== "object") return value;
  if (active.has(value)) throw new TypeError("cyclic profile data");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("profile data must use plain objects");
  active.add(value);
  const result: Record<string, unknown> = Object.create(null);
  for (const [key, item] of Object.entries(value)) result[key] = clone(item, active);
  active.delete(value);
  return result as T;
}

export function freeze<T>(value: T, seen = new Set<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) freeze(child, seen);
  return Object.freeze(value);
}

export function frozenCopy<T>(value: T): T {
  return freeze(clone(value));
}

export function sameRevision(left: ProfileRevision, right: ProfileRevision): boolean {
  if (left.status !== right.status) return false;
  return (
    left.status !== "available" ||
    (right.status === "available" && left.revision === right.revision)
  );
}

export function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function markDraftProvenance(
  profile: ResolvedProfile,
  profileId: string,
  revision: string,
): ResolvedProfile {
  let changed = false;
  const sections = Object.fromEntries(
    Object.entries(profile.sections).map(([section, resolved]) => {
      const provenance: Record<string, FieldProvenance> = Object.create(null);
      let sectionChanged = false;
      for (const [path, source] of Object.entries(resolved.provenance)) {
        const draftSource: FieldProvenance =
          source.kind === "saved" && source.profileId === profileId && source.revision === revision
            ? Object.freeze({ ...source, kind: "draft" })
            : source;
        sectionChanged ||= draftSource !== source;
        provenance[path] = draftSource;
      }
      if (!sectionChanged) return [section, resolved] as const;
      changed = true;
      return [
        section,
        Object.freeze({
          values: resolved.values,
          provenance: Object.freeze(provenance),
        }) satisfies ResolvedSection,
      ] as const;
    }),
  ) as ResolvedProfile["sections"];
  return changed ? Object.freeze({ ...profile, sections: Object.freeze(sections) }) : profile;
}
