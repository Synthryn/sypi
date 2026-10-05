import { createHash, randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { createOriginalStore } from "../artifacts/originals.ts";
import type { Journal } from "../storage/journal.ts";
import {
  createManagedFileTools,
  type ManagedFileExecution,
  type ManagedFileOwnerPort,
  type ManagedFileToolPort,
  type ManagedFileUserPolicy,
} from "../tools/managed-files.ts";
import type { ProfileAdmissionSnapshot, ProfileDraftCatalog } from "../profiles/drafts.ts";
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
    }
  | Exclude<RuntimeSubmissionAdmissionResult, { readonly status: "admitted" }>;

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

/** Internal runtime owner; authority is supplied at bootstrap, never by a submission. */
export class RuntimeFileExecutionOwner {
  readonly #admission: RuntimeSubmissionAdmission;
  readonly #workspaceRoot: string;
  readonly #originalsDirectory: string | undefined;
  readonly #policy: ManagedFileUserPolicy;
  readonly #owner: ManagedFileOwnerPort;
  readonly #journal: Journal;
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
        return Object.freeze({ status: "admitted" as const, admission, tools, execution });
      });
      this.#executions.set(result.admission, created);
      return created;
    });
  }
}
