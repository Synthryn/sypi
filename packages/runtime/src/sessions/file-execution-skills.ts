import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, posix, sep } from "node:path";
import { captureManagedFileSnapshotForAdmission } from "../tools/managed-files/snapshot.ts";
import {
  type ManagedFileAdmissionSnapshot,
  type ManagedFileExecution,
  type ManagedFileOwnerPort,
  type ManagedFileUserPolicy,
} from "../tools/managed-files/types.ts";
import type { SkillDocumentInspection } from "../skills/discovery.ts";

export interface RuntimeSkillInstruction {
  readonly skillId: string;
  readonly instructions: string;
  readonly source: {
    readonly rootDirectory: string;
    readonly skillDirectory: string;
    readonly skillFile: string;
    readonly grantId: string;
    readonly grantDirectory: string;
    readonly fileIdentity: ManagedFileAdmissionSnapshot["identity"];
    readonly directoryIdentity: ManagedFileAdmissionSnapshot["identity"];
  };
  readonly execution: ManagedFileExecution;
}

export interface SkippedSkill {
  readonly skillId: string;
  readonly reason: string;
}

export interface RuntimeSkillInstructions {
  readonly status: "ready" | "unavailable";
  readonly skills: readonly RuntimeSkillInstruction[];
  readonly isCurrent: () => Promise<boolean>;
  readonly hasCurrentAuthority: () => boolean;
}

export interface CapturedSkillInstructions {
  /** Selected skills that were not loaded. */
  readonly skipped?: readonly SkippedSkill[];
  readonly status: "ready" | "unavailable";
  readonly skills: readonly Omit<RuntimeSkillInstruction, "execution">[];
  readonly isCurrent: () => Promise<boolean>;
  readonly hasCurrentAuthority: () => boolean;
}

const EMPTY_SKILLS: readonly RuntimeSkillInstruction[] = Object.freeze([]);

function skillPath(directory: string, id: string): string {
  // A file grant names paths with forward slashes and refuses any other spelling.
  return posix.join(directory === "." ? "" : directory, id, "SKILL.md");
}

function relativePathInside(root: string, path: string): boolean {
  const value = relative(root, path);
  return value !== "" && value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value);
}

export function unavailableSkillInstructions(): RuntimeSkillInstructions {
  return Object.freeze({
    status: "unavailable",
    skills: EMPTY_SKILLS,
    isCurrent: async () => false,
    hasCurrentAuthority: () => false,
  });
}

async function grantWithdrawn(owner: ManagedFileOwnerPort, grantId: string): Promise<boolean> {
  try {
    return (await owner.isRevoked(grantId)) || owner.isRevokedNow(grantId);
  } catch {
    return true;
  }
}

export async function captureSkillInstructions(input: {
  readonly workspaceRoot: string;
  readonly selectedSkillIds: readonly string[];
  readonly policy: ManagedFileUserPolicy;
  readonly owner: ManagedFileOwnerPort;
  readonly canRead?: (path: string) => boolean;
  /** Skills named for this launch: all of them or none, since nothing else would say one is absent. */
  readonly requireAll?: boolean;
}): Promise<CapturedSkillInstructions> {
  const ids = [...new Set(input.selectedSkillIds)];
  if (ids.length === 0) {
    return Object.freeze({
      status: "ready",
      skills: EMPTY_SKILLS,
      isCurrent: async () => true,
      hasCurrentAuthority: () => true,
    });
  }
  const {
    inspectSkillDocument,
    isSkillName,
    MAX_SELECTED_SKILL_BYTES,
    MAX_SKILL_CANDIDATES,
    MAX_SKILL_ROOTS,
    MAX_SKILL_SELECTIONS,
    parseSkillInstructions,
  } = await import("../skills/discovery.ts");
  const readGrants = input.policy.grants.filter((grant) => grant.operations.includes("read"));
  if (
    ids.length > MAX_SKILL_SELECTIONS ||
    readGrants.length > MAX_SKILL_ROOTS ||
    readGrants.length * ids.length > MAX_SKILL_CANDIDATES ||
    ids.some((id) => !isSkillName(id))
  ) {
    return unavailableSkillInstructions();
  }
  let workspaceRoot: string;
  try {
    workspaceRoot = await realpath(input.workspaceRoot);
  } catch {
    return unavailableSkillInstructions();
  }

  const skills: Omit<RuntimeSkillInstruction, "execution">[] = [];
  const skipped: SkippedSkill[] = [];
  let totalBytes = 0;
  // One skill that cannot be loaded is left out and named; it never takes the others with it.
  for (const skillId of ids) {
    const skip = (reason: string): void => void skipped.push(Object.freeze({ skillId, reason }));
    const candidates: {
      readonly grant: ManagedFileUserPolicy["grants"][number];
      readonly inspection: Extract<SkillDocumentInspection, { status: "available" }>;
    }[] = [];
    let unsafe = false;
    for (const grant of readGrants) {
      if (input.canRead && !input.canRead(skillPath(grant.directory, skillId))) continue;
      const inspection = await inspectSkillDocument(join(workspaceRoot, grant.directory), skillId);
      if (inspection.status === "unsafe") unsafe = true;
      if (inspection.status === "available") candidates.push({ grant, inspection });
    }
    const candidate = candidates[0];
    if (unsafe) {
      skip("unsafe path, such as a link leading out of its folder");
      continue;
    }
    if (!candidate || candidates.length > 1) {
      skip(candidate ? "found in more than one folder" : "not found");
      continue;
    }

    let snapshot: ManagedFileAdmissionSnapshot;
    let directoryIdentity: ManagedFileAdmissionSnapshot["identity"];
    try {
      const before = await lstat(candidate.inspection.source.skillDirectory, { bigint: true });
      snapshot = await captureManagedFileSnapshotForAdmission({
        root: workspaceRoot,
        path: skillPath(candidate.grant.directory, skillId),
        grantId: candidate.grant.id,
        grantDirectory: candidate.grant.directory,
        policy: input.policy,
        owner: input.owner,
      });
      const after = await lstat(candidate.inspection.source.skillDirectory, { bigint: true });
      if (
        !before.isDirectory() ||
        before.isSymbolicLink() ||
        !after.isDirectory() ||
        after.isSymbolicLink() ||
        before.dev !== after.dev ||
        before.ino !== after.ino
      ) {
        skip("changed while it was read");
        continue;
      }
      directoryIdentity = Object.freeze({ device: String(before.dev), inode: String(before.ino) });
    } catch {
      // A withdrawn permission is not a bad skill: the whole selection stops, as before.
      if (await grantWithdrawn(input.owner, candidate.grant.id))
        return unavailableSkillInstructions();
      skip("cannot be read");
      continue;
    }
    if (
      snapshot.path !== candidate.inspection.source.skillFile ||
      snapshot.identity.device !== candidate.inspection.identity.device ||
      snapshot.identity.inode !== candidate.inspection.identity.inode
    ) {
      skip("changed while it was read");
      continue;
    }

    const instructions = parseSkillInstructions(snapshot.text, skillId);
    if (instructions === undefined) {
      skip("its front matter is missing or invalid");
      continue;
    }
    const bytes = Buffer.byteLength(snapshot.text, "utf8");
    if (totalBytes + bytes > MAX_SELECTED_SKILL_BYTES) {
      skip("over the size limit for loaded skills");
      continue;
    }
    totalBytes += bytes;
    skills.push(
      Object.freeze({
        skillId,
        instructions,
        source: Object.freeze({
          rootDirectory: snapshot.rootDirectory,
          skillDirectory: dirname(snapshot.path),
          skillFile: snapshot.path,
          grantId: snapshot.grantId,
          grantDirectory: candidate.grant.directory,
          fileIdentity: snapshot.identity,
          directoryIdentity,
        }),
      }),
    );
  }

  if (input.requireAll && skipped.length > 0) return unavailableSkillInstructions();
  const frozenSkills = Object.freeze(skills);
  const grantIds = Object.freeze([...new Set(frozenSkills.map((skill) => skill.source.grantId))]);
  return Object.freeze({
    status: "ready",
    skills: frozenSkills,
    skipped: Object.freeze(skipped),
    hasCurrentAuthority: () => {
      try {
        const revoked: unknown = input.owner.isRevokedNow(...grantIds);
        return revoked === false;
      } catch {
        return false;
      }
    },
    isCurrent: async () => {
      for (const skill of frozenSkills) {
        const grant = input.policy.grants.find(
          (candidate) =>
            candidate.id === skill.source.grantId &&
            candidate.directory === skill.source.grantDirectory &&
            candidate.operations.includes("read"),
        );
        if (!grant || !relativePathInside(skill.source.rootDirectory, skill.source.skillFile)) {
          return false;
        }
        try {
          if (
            (await input.owner.isRevoked(skill.source.grantId)) ||
            input.owner.isRevokedNow(skill.source.grantId)
          ) {
            return false;
          }
        } catch {
          return false;
        }
      }
      return true;
    },
  });
}
