import { createHash, randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { createOriginalStore } from "../artifacts/originals.ts";
import type { Journal } from "../storage/journal.ts";
import {
  captureManagedFileSnapshotForAdmission,
  createManagedFileTools,
  type ManagedFileAdmissionSnapshot,
  type ManagedFileExecution,
  type ManagedFileOwnerPort,
  type ManagedFileToolPort,
  type ManagedFileUserPolicy,
} from "../tools/managed-files.ts";
import type { ProfileAdmissionSnapshot, ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { SkillDocumentInspection } from "../skills/discovery.ts";
import {
  RuntimeSubmissionAdmission,
  type AcceptedRuntimeSubmission,
  type RuntimeSubmissionAdmissionResult,
  type RuntimeSubmissionInput,
} from "./admission.ts";

export type RuntimeFileExecutionResult =
  | {
      readonly status: "admitted";
      readonly admission: AcceptedRuntimeSubmission;
      readonly tools: ManagedFileToolPort;
      readonly execution: ManagedFileExecution;
      readonly skillInstructions: RuntimeSkillInstructions;
    }
  | Exclude<RuntimeSubmissionAdmissionResult, { readonly status: "admitted" }>;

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
  };
  readonly execution: ManagedFileExecution;
}

export interface RuntimeSkillInstructions {
  readonly status: "ready" | "unavailable";
  readonly skills: readonly RuntimeSkillInstruction[];
  readonly isCurrent: () => Promise<boolean>;
  readonly hasCurrentAuthority: () => boolean;
}

const EMPTY_SKILLS: readonly RuntimeSkillInstruction[] = Object.freeze([]);

function copyPolicy(policy: ManagedFileUserPolicy): ManagedFileUserPolicy {
  return Object.freeze({
    grants: Object.freeze(
      policy.grants.map((grant) =>
        Object.freeze({
          id: grant.id,
          directory: grant.directory,
          operations: Object.freeze([...grant.operations]),
        }),
      ),
    ),
  });
}

function configRevision(snapshot: ProfileAdmissionSnapshot): string {
  const configuration = JSON.stringify([
    snapshot.profile.profileId,
    snapshot.revisions,
    snapshot.profile.sections,
  ]);
  return `sha256:${createHash("sha256").update(configuration).digest("hex")}`;
}

function skillPath(directory: string, id: string): string {
  return join(directory === "." ? "" : directory, id, "SKILL.md");
}

function relativePathInside(root: string, path: string): boolean {
  const value = relative(root, path);
  return value !== "" && value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value);
}

function unavailableSkillInstructions(): RuntimeSkillInstructions {
  return Object.freeze({
    status: "unavailable",
    skills: EMPTY_SKILLS,
    isCurrent: async () => false,
    hasCurrentAuthority: () => false,
  });
}

async function captureSkillInstructions(input: {
  readonly workspaceRoot: string;
  readonly selectedSkillIds: readonly string[];
  readonly policy: ManagedFileUserPolicy;
  readonly owner: ManagedFileOwnerPort;
  readonly execution: ManagedFileExecution;
}): Promise<RuntimeSkillInstructions> {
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

  const skills: RuntimeSkillInstruction[] = [];
  let totalBytes = 0;
  for (const skillId of ids) {
    const candidates: {
      readonly grant: ManagedFileUserPolicy["grants"][number];
      readonly inspection: Extract<SkillDocumentInspection, { status: "available" }>;
    }[] = [];
    for (const grant of readGrants) {
      const inspection = await inspectSkillDocument(join(workspaceRoot, grant.directory), skillId);
      if (inspection.status === "unsafe") return unavailableSkillInstructions();
      if (inspection.status === "available") candidates.push({ grant, inspection });
      if (candidates.length > 1) return unavailableSkillInstructions();
    }
    const candidate = candidates[0];
    if (!candidate) return unavailableSkillInstructions();

    let snapshot: ManagedFileAdmissionSnapshot;
    try {
      snapshot = await captureManagedFileSnapshotForAdmission({
        root: workspaceRoot,
        path: skillPath(candidate.grant.directory, skillId),
        grantId: candidate.grant.id,
        grantDirectory: candidate.grant.directory,
        policy: input.policy,
        owner: input.owner,
      });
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
        }),
        execution: Object.freeze({ ...input.execution }),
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

/** Internal runtime owner; authority is supplied at bootstrap, never by a submission. */
export class RuntimeFileExecutionOwner {
  readonly #admission: RuntimeSubmissionAdmission;
  readonly #workspaceRoot: string;
  readonly #originalsDirectory: string | undefined;
  readonly #policy: ManagedFileUserPolicy;
  readonly #owner: ManagedFileOwnerPort;
  readonly #journal: Journal;
  readonly #selectedSkillIds: readonly string[];
  // Admission reuses its result object for an identical reconnect, pinning one tool owner/run.
  readonly #executions = new WeakMap<
    AcceptedRuntimeSubmission,
    Promise<RuntimeFileExecutionResult>
  >();

  constructor(input: {
    readonly workspaceRoot: string;
    readonly originalsDirectory?: string;
    readonly policy: ManagedFileUserPolicy;
    readonly owner: ManagedFileOwnerPort;
    readonly profiles: ProfileDraftCatalog;
    readonly journal: Journal;
    readonly selectedSkillIds?: readonly string[];
  }) {
    if (!isAbsolute(input.workspaceRoot) || input.workspaceRoot.includes("\0")) {
      throw new TypeError("workspace root must be an absolute path");
    }
    if (
      input.originalsDirectory !== undefined &&
      (!isAbsolute(input.originalsDirectory) || input.originalsDirectory.includes("\0"))
    ) {
      throw new TypeError("originals directory must be an absolute path");
    }
    this.#workspaceRoot = input.workspaceRoot;
    this.#originalsDirectory = input.originalsDirectory;
    this.#policy = copyPolicy(input.policy);
    this.#owner = input.owner;
    this.#journal = input.journal;
    if (
      input.selectedSkillIds !== undefined &&
      (!Array.isArray(input.selectedSkillIds) ||
        input.selectedSkillIds.some((id) => typeof id !== "string"))
    ) {
      throw new TypeError("selected Skill IDs must be strings");
    }
    this.#selectedSkillIds = Object.freeze([...new Set(input.selectedSkillIds ?? [])]);
    this.#admission = new RuntimeSubmissionAdmission({
      profiles: input.profiles,
      journal: input.journal,
    });
  }

  submit(
    input: RuntimeSubmissionInput,
    profileDraftClientId?: string,
  ): Promise<RuntimeFileExecutionResult> {
    return this.#admission.admit(input, profileDraftClientId).then((result) => {
      if (result.status !== "admitted") return result;

      const existing = this.#executions.get(result.admission);
      if (existing) return existing;

      const created = Promise.resolve().then(async () => {
        const admission = result.admission;
        const profileId = admission.profile.profile.profileId;
        if (profileId !== admission.profileId) {
          throw new TypeError("admitted profile identity does not match its snapshot");
        }
        const execution = Object.freeze({
          profileId,
          runId: randomUUID(),
          generation: randomUUID(),
          configRevision: configRevision(admission.profile),
        });
        const originalStore =
          this.#originalsDirectory === undefined
            ? undefined
            : createOriginalStore({
                directory: this.#originalsDirectory,
                scope: admission.scope,
                journal: this.#journal,
              });
        const tools = await createManagedFileTools({
          root: this.#workspaceRoot,
          execution,
          scope: admission.scope,
          policy: this.#policy,
          owner: this.#owner,
          journal: this.#journal,
          ...(originalStore === undefined ? {} : { originalStore }),
        });
        const skillInstructions = await captureSkillInstructions({
          workspaceRoot: this.#workspaceRoot,
          selectedSkillIds: this.#selectedSkillIds,
          policy: this.#policy,
          owner: this.#owner,
          execution,
        });
        return Object.freeze({
          status: "admitted" as const,
          admission,
          tools,
          execution,
          skillInstructions,
        });
      });
      this.#executions.set(result.admission, created);
      return created;
    });
  }
}
