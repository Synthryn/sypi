import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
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

export interface RuntimeSkillInstructions {
  readonly status: "ready" | "unavailable";
  readonly skills: readonly RuntimeSkillInstruction[];
  readonly isCurrent: () => Promise<boolean>;
  readonly hasCurrentAuthority: () => boolean;
}

export interface CapturedSkillInstructions {
  readonly status: "ready" | "unavailable";
  readonly skills: readonly Omit<RuntimeSkillInstruction, "execution">[];
  readonly isCurrent: () => Promise<boolean>;
  readonly hasCurrentAuthority: () => boolean;
}

const EMPTY_SKILLS: readonly RuntimeSkillInstruction[] = Object.freeze([]);

function skillPath(directory: string, id: string): string {
  return join(directory === "." ? "" : directory, id, "SKILL.md");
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

export async function captureSkillInstructions(input: {
  readonly workspaceRoot: string;
  readonly selectedSkillIds: readonly string[];
  readonly policy: ManagedFileUserPolicy;
  readonly owner: ManagedFileOwnerPort;
  readonly canRead?: (path: string) => boolean;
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
  let totalBytes = 0;
  for (const skillId of ids) {
    const candidates: {
      readonly grant: ManagedFileUserPolicy["grants"][number];
      readonly inspection: Extract<SkillDocumentInspection, { status: "available" }>;
    }[] = [];
    for (const grant of readGrants) {
      if (input.canRead && !input.canRead(skillPath(grant.directory, skillId))) continue;
      const inspection = await inspectSkillDocument(join(workspaceRoot, grant.directory), skillId);
      if (inspection.status === "unsafe") return unavailableSkillInstructions();
      if (inspection.status === "available") candidates.push({ grant, inspection });
      if (candidates.length > 1) return unavailableSkillInstructions();
    }
    const candidate = candidates[0];
    if (!candidate) return unavailableSkillInstructions();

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
      )
        return unavailableSkillInstructions();
      directoryIdentity = Object.freeze({ device: String(before.dev), inode: String(before.ino) });
    } catch {
      return unavailableSkillInstructions();
    }
    if (
      snapshot.path !== candidate.inspection.source.skillFile ||
      snapshot.identity.device !== candidate.inspection.identity.device ||
      snapshot.identity.inode !== candidate.inspection.identity.inode
    ) {
      return unavailableSkillInstructions();
    }

    const instructions = parseSkillInstructions(snapshot.text, skillId);
    if (instructions === undefined) return unavailableSkillInstructions();
    totalBytes += Buffer.byteLength(snapshot.text, "utf8");
    if (totalBytes > MAX_SELECTED_SKILL_BYTES) return unavailableSkillInstructions();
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

  const frozenSkills = Object.freeze(skills);
  const grantIds = Object.freeze([...new Set(frozenSkills.map((skill) => skill.source.grantId))]);
  return Object.freeze({
    status: "ready",
    skills: frozenSkills,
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
