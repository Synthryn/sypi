import { createRootedFileTools } from "../tools/added-roots.ts";
import { addressRunFor, readsWorkspace } from "../addresses/run.ts";
import { createSkillFiles } from "../addresses/skill-files.ts";
import { todoSessionKey } from "../tools/todo.ts";
import { loadRuleFiles, parseRuleFileSetting, type RuleFiles } from "../context/rule-files.ts";
import { contextSettings } from "../profiles/context-settings.ts";
import { resolveChildWork } from "../profiles/child-work.ts";
import type { ChildAdmissionRecord } from "../storage/child-work.ts";
import type { ChildModelRef, ChildRoleBinding } from "../../../protocol/src/child-work-contract.ts";
import { isDeepStrictEqual } from "node:util";
import {
  restorePluginCustomization,
  type PluginCustomizationResolution,
} from "../profiles/customization.ts";
import { createHash, randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { createOriginalStore } from "../artifacts/originals.ts";
import { registerSelectedSkillSnapshot } from "../usage/contributors.ts";
import { runToolsFor } from "../agent/run-tools.ts";
import type { Journal, JournalScope, JournalFrozenSelection } from "../storage/journal.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type { PluginGenerationRegistry } from "../plugins/generations.ts";
import type { AuthoritySnapshot } from "../permissions/grants.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import { restrictGrants } from "../service/unattended-grants.ts";
import { unattendedGrantIds } from "./admission-ceiling.ts";
import type {
  ManagedFileExecution,
  ManagedFileOwnerPort,
  ManagedFileToolPort,
  ManagedFileUserPolicy,
} from "../tools/managed-files/types.ts";
import type { ProfileDraftCatalog } from "../profiles/drafts.ts";
import type { ProfileAdmissionSnapshot } from "../profiles/drafts/types.ts";
import {
  canonicalSkillProjectIdentity,
  resolveEffectiveSkillSettings,
  type SkillSettingsSnapshot,
  type SkillSettingsStore,
} from "../skills/settings.ts";
import {
  RuntimeSubmissionAdmission,
  type AcceptedRuntimeSubmission,
  type RuntimeSubmissionAdmissionResult,
  type RuntimeSubmissionInput,
} from "./admission.ts";
import {
  type CapturedSkillInstructions,
  type RuntimeSkillInstruction,
  type RuntimeSkillInstructions,
  captureSkillInstructions,
  unavailableSkillInstructions,
} from "./file-execution-skills.ts";

export interface CapturedSubmissionConfiguration {
  readonly profile: ProfileAdmissionSnapshot;
  readonly skillSettings: SkillSettingsSnapshot;
}

export type RuntimeFileExecutionResult =
  | {
      readonly status: "admitted";
      readonly admission: AcceptedRuntimeSubmission;
      readonly tools: ManagedFileToolPort;
      readonly execution: ManagedFileExecution;
      readonly customization?: PluginCustomizationResolution;
      readonly grantAuthority?: AuthoritySnapshot;
      readonly commandAuthorityAvailable?: boolean;
      readonly skillInstructions: RuntimeSkillInstructions;
      readonly skillResources?: ManagedFileToolPort["skillResources"];
      /** Rule files of other tools read at admission; a queued message keeps what it saw. */
      readonly ruleFiles?: RuleFiles;
      /** The kinds of meta address this run can use, as the model's instructions list them. */
      readonly addressInstructions?: string;
      /** Added workspace roots this run was admitted with; the instructions name them. */
      readonly directories?: readonly string[];
    }
  | Exclude<RuntimeSubmissionAdmissionResult, { readonly status: "admitted" }>;

function copyPolicy(policy: ManagedFileUserPolicy): ManagedFileUserPolicy {
  return Object.freeze({
    ...(policy.searchExcludes
      ? {
          searchExcludes: Object.freeze({
            profile: Object.freeze([...(policy.searchExcludes.profile ?? [])]),
            workspace: Object.freeze([...(policy.searchExcludes.workspace ?? [])]),
          }),
        }
      : {}),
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

function configRevision(
  snapshot: ProfileAdmissionSnapshot,
  settingsRevision = 0,
  workspaceIdentity = "",
): string {
  const configuration = JSON.stringify([
    snapshot.profile.profileId,
    snapshot.revisions,
    snapshot.profile.sections,
    settingsRevision,
    workspaceIdentity,
  ]);
  return `sha256:${createHash("sha256").update(configuration).digest("hex")}`;
}

interface FrozenFileSelection {
  readonly workspaceRoot: string;
  readonly executionIdentity: ManagedFileExecution;
  readonly pluginPackages?: readonly string[];
  readonly customization?: PluginCustomizationResolution;
  readonly workspaceIdentity: string | null;
  readonly grantAuthority?: AuthoritySnapshot;
  // Absent in older v5 records: never infer authority from restart configuration.
  readonly commandAuthorityAvailable?: boolean;
  readonly policy: ManagedFileUserPolicy;
  readonly selection: {
    readonly selectedSkillIds: readonly string[];
    readonly disabledSkillIds: readonly string[];
    readonly settingsRevision: number;
  };
  readonly skills: readonly Omit<RuntimeSkillInstruction, "execution">[];
  readonly skillStatus: "ready" | "unavailable";
  /** Physical roots the session had added when the run was admitted; absent in older records. */
  readonly directories?: readonly string[];
}

/** Internal runtime owner; authority is supplied at bootstrap, never by a submission. */
export class RuntimeFileExecutionOwner {
  readonly #admission: RuntimeSubmissionAdmission;
  readonly #workspaceRoot: string;
  readonly #originalsDirectory: string | undefined;
  readonly #policy: ManagedFileUserPolicy;
  readonly #owner: ManagedFileOwnerPort;
  readonly #journal: Journal;
  readonly #selectedSkillIds: readonly string[] | undefined;
  readonly #skillSettings: SkillSettingsStore | undefined;
  readonly #workspaceIdentity: string | undefined;
  readonly #grants: GrantEnforcement | undefined;
  readonly #addedRoots: () => Promise<readonly string[]>;
  readonly #captureCustomization:
    | ((profile: ProfileAdmissionSnapshot) => PluginCustomizationResolution)
    | undefined;
  readonly #checkResumeBindings:
    | ((profile: ProfileAdmissionSnapshot) => Promise<boolean>)
    | undefined;
  readonly #generations:
    | PluginGenerationRegistry
    | (() => PluginGenerationRegistry | undefined)
    | undefined;
  readonly #skillSelections = new WeakMap<
    AcceptedRuntimeSubmission,
    {
      readonly selectedSkillIds: readonly string[];
      readonly disabledSkillIds: readonly string[];
      readonly settingsRevision: number;
    }
  >();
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
    readonly generations?: PluginGenerationRegistry | (() => PluginGenerationRegistry | undefined);
    readonly selectedSkillIds?: readonly string[];
    readonly skillSettings?: SkillSettingsStore;
    readonly workspaceIdentity?: string;
    readonly grants?: GrantEnforcement;
    /** The resolved roots added to the workspace for the next run; none when absent. */
    readonly addedRoots?: () => Promise<readonly string[]>;
    readonly commandPolicyConfigured?: boolean;
    readonly captureCustomization?: (
      profile: ProfileAdmissionSnapshot,
    ) => PluginCustomizationResolution;
    /** Checks credential/provider/model references against current availability, never resolves replacements. */
    readonly checkResumeBindings?: (profile: ProfileAdmissionSnapshot) => Promise<boolean>;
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
    this.#skillSettings = input.skillSettings;
    this.#workspaceIdentity = input.workspaceIdentity;
    this.#grants = input.grants;
    this.#addedRoots = input.addedRoots ?? (() => Promise.resolve([]));
    this.#checkResumeBindings = input.checkResumeBindings;
    this.#captureCustomization = input.captureCustomization;
    this.#generations = input.generations;
    if (input.skillSettings && (!input.workspaceIdentity || !isAbsolute(input.workspaceIdentity)))
      throw new TypeError("Skill settings require the canonical workspace identity");
    if (
      input.selectedSkillIds !== undefined &&
      (!Array.isArray(input.selectedSkillIds) ||
        input.selectedSkillIds.some((id) => typeof id !== "string"))
    ) {
      throw new TypeError("selected Skill IDs must be strings");
    }
    this.#selectedSkillIds =
      input.selectedSkillIds === undefined
        ? undefined
        : Object.freeze([...new Set(input.selectedSkillIds)]);
    this.#admission = new RuntimeSubmissionAdmission({
      profiles: input.profiles,
      journal: input.journal,
      ...(input.generations ? { generations: input.generations } : {}),
      captureExecution: async (profile, skillSettingsSnapshot, generation) => {
        resolveChildWork(profile.profile.sections.pluginConfiguration.values["hostChildWork"]);
        const customization = input.captureCustomization?.(profile);
        const selection = this.#captureSelection({
          profile,
          ...(skillSettingsSnapshot === undefined ? {} : { skillSettingsSnapshot }),
        });
        const authority = await this.#grants?.capture(profile.profile.profileId);
        const captured =
          selection.disabledSkillIds.length > 0
            ? unavailableSkillInstructions()
            : await captureSkillInstructions({
                workspaceRoot: this.#workspaceRoot,
                selectedSkillIds: selection.selectedSkillIds,
                policy: this.#policy,
                owner: this.#owner,
                ...(this.#grants && authority
                  ? {
                      canRead: (path: string) =>
                        this.#grants?.match(profile.profile.profileId, authority, {
                          family: "file",
                          operation: "read",
                          path,
                        }) !== undefined,
                    }
                  : {}),
              });
        if (authority && !this.#grants?.current(profile.profile.profileId, authority))
          throw new Error("profile authority changed during file admission");
        const directories = await this.#addedRoots();
        const frozen: FrozenFileSelection = {
          workspaceRoot: this.#workspaceRoot,
          ...(customization ? { customization } : {}),
          workspaceIdentity: this.#workspaceIdentity ?? null,
          ...(authority ? { grantAuthority: authority } : {}),
          commandAuthorityAvailable:
            input.commandPolicyConfigured === true ||
            authority?.grants.some(
              (grant) =>
                grant.profileId === profile.profile.profileId &&
                grant.status === "active" &&
                grant.selector.family === "command" &&
                (grant.scope.kind === "all-workspaces" ||
                  grant.scope.workspaceId === this.#workspaceIdentity),
            ) === true,
          executionIdentity: Object.freeze({
            profileId: profile.profile.profileId,
            runId: randomUUID(),
            generation: generation?.generation.graph.revision ?? randomUUID(),
            configRevision: configRevision(
              profile,
              selection.settingsRevision,
              this.#workspaceIdentity ?? "",
            ),
          }),
          ...(generation
            ? {
                pluginPackages: generation.generation.graph.packages
                  .map(({ review }) => review.sha256)
                  .toSorted(),
              }
            : {}),
          policy: this.#policy,
          selection,
          skills: captured.skills,
          skillStatus: captured.status,
          ...(directories.length === 0 ? {} : { directories }),
        };
        return frozen as unknown as ControlValue;
      },
    });
  }

  /** The address kinds a run under `profile` with these skills would be told about; absent without addresses. */
  previewAddressInstructions(
    profile: ProfileAdmissionSnapshot,
    skills: readonly { readonly skillId: string }[],
  ): string | undefined {
    const services = runToolsFor(this.#journal)?.addresses;
    return services?.runtime?.instructions({
      profileId: profile.profile.profileId,
      writes: services.writes,
      workspaceReadable: readsWorkspace(this.#policy, this.#workspaceRoot),
      skills: skills.map((skill) => ({ id: skill.skillId, text: "" })),
    });
  }

  async capturePreviewSkills(
    selectedSkillIds: readonly string[],
    profileId?: string,
  ): Promise<CapturedSkillInstructions> {
    const authority = profileId === undefined ? undefined : await this.#grants?.capture(profileId);
    const captured = await captureSkillInstructions({
      workspaceRoot: this.#workspaceRoot,
      selectedSkillIds,
      policy: this.#policy,
      owner: this.#owner,
      ...(this.#grants && authority && profileId !== undefined
        ? {
            canRead: (path: string) =>
              this.#grants?.match(profileId, authority, {
                family: "file",
                operation: "read",
                path,
              }) !== undefined,
          }
        : {}),
    });
    if (authority && profileId !== undefined && !this.#grants?.current(profileId, authority))
      return unavailableSkillInstructions();
    return captured;
  }

  submit(
    input: RuntimeSubmissionInput,
    profileDraftClientId?: string,
    captured?: CapturedSubmissionConfiguration,
  ): Promise<RuntimeFileExecutionResult> {
    if (this.#skillSettings && this.#workspaceIdentity) {
      try {
        if (canonicalSkillProjectIdentity(this.#workspaceRoot) !== this.#workspaceIdentity)
          throw new TypeError("workspace identity changed after Skills settings bootstrap");
      } catch (error) {
        return Promise.resolve({
          status: "invalid",
          error: error instanceof Error ? error.message : "workspace identity is unavailable",
        });
      }
    }
    const admit = (settings?: SkillSettingsSnapshot): Promise<RuntimeFileExecutionResult> =>
      this.#admission
        .admit(input, profileDraftClientId, settings, captured?.profile)
        .then((result) =>
          result.status === "admitted" ? this.#executeAdmission(result.admission) : result,
        );
    if (captured) return admit(captured.skillSettings);
    if (
      !this.#skillSettings ||
      (this.#selectedSkillIds !== undefined && this.#selectedSkillIds.length === 0)
    ) {
      return admit();
    }
    try {
      return this.#skillSettings.withSnapshot((settings) => admit(settings));
    } catch (error) {
      return Promise.resolve({
        status: "invalid",
        error: error instanceof Error ? error.message : "Skill settings are unavailable",
      });
    }
  }

  /** Internal child admission consumes the original snapshot, never today's editable profile. */
  async admitChild(input: {
    readonly parent: Extract<RuntimeFileExecutionResult, { status: "admitted" }>;
    readonly role: ChildRoleBinding;
    /** The provider binding to run on in place of the role's own (a fallback attempt). */
    readonly binding?: ChildModelRef;
    /** An isolated child's own checkout: its file tools are rooted here and it runs no commands. */
    readonly workspaceRoot?: string;
    readonly scope: JournalScope;
    readonly message: ControlValue;
    readonly record: ChildAdmissionRecord;
  }): Promise<Extract<RuntimeFileExecutionResult, { status: "admitted" }>> {
    const { parent, role, scope, record } = input;
    const bound = input.binding ?? role;
    if (
      !isDeepStrictEqual(record.snapshot.parent.execution, parent.execution) ||
      !isDeepStrictEqual(record.snapshot.parent.identity, parent.admission.scope.identity) ||
      record.snapshot.parent.submissionId !== parent.admission.scope.submissionId ||
      record.snapshot.child.execution.profileId !== parent.execution.profileId ||
      record.snapshot.child.submissionId !== scope.submissionId ||
      !isDeepStrictEqual(record.snapshot.child.identity, scope.identity) ||
      !isDeepStrictEqual(record.snapshot.role, role)
    )
      throw new Error("child association does not match its admitted owner");
    if (parent.admission.receipt.queue?.enqueue.child)
      throw new Error("child delegation refused: depth-limit");
    const configured = resolveChildWork(
      parent.admission.profile.profile.sections.pluginConfiguration.values["hostChildWork"],
    );
    if (!configured.roles.some((candidate) => isDeepStrictEqual(candidate, role)))
      throw new Error("child role is outside the admitted parent envelope");
    const frozen = parent.admission.frozenSelection?.execution as unknown as
      | FrozenFileSelection
      | undefined;
    if (!frozen) throw new Error("parent execution snapshot is unavailable");
    if (role.fileGrantIds.some((id) => !frozen.policy.grants.some((grant) => grant.id === id)))
      throw new Error("child file policy exceeds parent authority");
    const profile: ProfileAdmissionSnapshot = {
      ...parent.admission.profile,
      profile: {
        ...parent.admission.profile.profile,
        sections: {
          ...parent.admission.profile.profile.sections,
          authReferences: {
            ...parent.admission.profile.profile.sections.authReferences,
            values: {
              credentialReference: bound.credentialReference,
              modelReference: bound.modelReference,
            },
          },
          skills: { values: {}, provenance: {} },
          pluginConfiguration: {
            ...parent.admission.profile.profile.sections.pluginConfiguration,
            values: {
              ...parent.admission.profile.profile.sections.pluginConfiguration.values,
              hostChildWork: { ...configured, roles: [] } as unknown as ControlValue,
            },
          },
        },
      },
    };
    if (!this.#checkResumeBindings || !(await this.#checkResumeBindings(profile)))
      throw new Error("explicit child provider binding is unavailable");
    const allowed = new Set(
      role.tools.flatMap((target) => (target.kind === "core" ? [target.id] : [])),
    );
    const childExecution: FrozenFileSelection = {
      ...frozen,
      ...(input.workspaceRoot === undefined ? {} : { workspaceRoot: input.workspaceRoot }),
      executionIdentity: record.snapshot.child.execution,
      policy: {
        ...(frozen.policy.searchExcludes ? { searchExcludes: frozen.policy.searchExcludes } : {}),
        grants: frozen.policy.grants
          .filter((grant) => role.fileGrantIds.includes(grant.id))
          .map((grant) => ({
            ...grant,
            operations: grant.operations.filter((operation) =>
              operation === "read"
                ? allowed.has("read") || allowed.has("search") || allowed.has("workspace_search")
                : allowed.has(operation),
            ),
          })),
      },
      commandAuthorityAvailable:
        frozen.commandAuthorityAvailable === true &&
        allowed.has("command") &&
        input.workspaceRoot === undefined,
      skills: [],
      skillStatus: "ready",
      selection: { ...frozen.selection, selectedSkillIds: [], disabledSkillIds: [] },
    };
    const frozenSelection: JournalFrozenSelection = {
      profile,
      execution: childExecution as unknown as ControlValue,
    };
    const ceiling = parent.admission.receipt.queue?.enqueue.references["admissionCeiling"];
    const transition = await this.#journal.admit({
      scope,
      payload: input.message,
      enqueue: {
        profileId: parent.execution.profileId,
        message: input.message,
        selectionRevision: record.snapshot.child.execution.configRevision,
        // The root's ceiling binds its children: they must not regain grants the root was denied.
        references: ceiling === undefined ? {} : { admissionCeiling: ceiling },
        frozenSelection,
        child: record,
      },
    });
    const admission: AcceptedRuntimeSubmission = {
      scope,
      profileId: parent.execution.profileId,
      message: input.message,
      profile,
      receipt: transition.submission,
      sequence: transition.sequence,
      frozenSelection,
    };
    const result = await this.#executeAdmission(admission);
    if (result.status !== "admitted")
      throw new Error("child admission could not retain its execution");
    const tools: ManagedFileToolPort = {
      read: async (request) =>
        allowed.has("read") ? result.tools.read(request) : { status: "denied", reason: "policy" },
      search: async (request) =>
        allowed.has("search")
          ? result.tools.search(request)
          : { status: "denied", reason: "policy" },
      workspaceSearch: async (request, signal) =>
        allowed.has("workspace_search")
          ? result.tools.workspaceSearch(request, signal)
          : { status: "denied", reason: "policy" },
      edit: async (request) =>
        allowed.has("edit") ? result.tools.edit(request) : { status: "denied", reason: "policy" },
      ...(allowed.has("write") && result.tools.write ? { write: result.tools.write } : {}),
    };
    return Object.freeze({
      ...result,
      // After explicit Resume only the parent's rebound customization names live registrations.
      ...(parent.customization === undefined ? {} : { customization: parent.customization }),
      tools: Object.freeze(tools),
    });
  }
  /** Rebuilds tools for explicit Resume without resolving today's profile or Skill settings. */
  async rehydrate(scope: JournalScope): Promise<RuntimeFileExecutionResult> {
    if ((await this.#journal.readSubmission(scope))?.queue?.enqueue.child)
      return {
        status: "invalid",
        error: "child runs cannot be resumed; admit a new root explicitly",
      };
    const result = await this.#admission.rehydrate(scope, (frozen) => this.#revalidate(frozen));
    if (result.status !== "admitted") return result;
    try {
      const executed = await this.#executeAdmission(result.admission);
      if (executed.status !== "admitted" || !executed.customization?.bindings.length)
        return executed;
      let customization: PluginCustomizationResolution | undefined;
      try {
        const current = this.#captureCustomization?.(result.admission.profile);
        if (current) customization = restorePluginCustomization(executed.customization, current);
      } catch {
        // Unavailable captured bindings are a refusal, not permission to select new ones.
      }
      if (!customization) {
        result.admission.generationLease?.release();
        return {
          status: "invalid",
          error: "frozen contribution metadata is unavailable or changed",
        };
      }
      return Object.freeze({ ...executed, customization });
    } catch (error) {
      result.admission.generationLease?.release();
      throw error;
    }
  }

  async #revalidate(frozen: JournalFrozenSelection): Promise<string | undefined> {
    const context = frozen.execution as unknown as FrozenFileSelection | undefined;
    if (
      !context ||
      context.workspaceRoot !== this.#workspaceRoot ||
      context.workspaceIdentity !== (this.#workspaceIdentity ?? null)
    )
      return "frozen workspace is unavailable";
    if (context.skillStatus !== "ready") return "admitted Skill snapshot is unavailable";
    if (context.executionIdentity.profileId !== frozen.profile.profile.profileId)
      return "admitted execution identity is unavailable";
    if (this.#grants) await this.#grants.capture(context.executionIdentity.profileId);
    if (
      this.#grants &&
      (!context.grantAuthority ||
        !this.#grants.current(context.executionIdentity.profileId, context.grantAuthority))
    )
      return "admitted persistent authority is unavailable";
    for (const grant of context.policy.grants) {
      const current = this.#policy.grants.find((candidate) => candidate.id === grant.id);
      const revoked: unknown = await this.#owner.isRevoked(grant.id);
      const revokedNow: unknown = this.#owner.isRevokedNow(grant.id);
      if (
        !current ||
        current.directory !== grant.directory ||
        grant.operations.some((operation) => !current.operations.includes(operation)) ||
        revoked !== false ||
        revokedNow !== false
      )
        return "admitted grant was revoked or is unavailable";
    }
    if (this.#checkResumeBindings) {
      if (!(await this.#checkResumeBindings(frozen.profile)))
        return "admitted credential or provider binding was revoked or is unavailable";
    } else if (Object.keys(frozen.profile.profile.sections.authReferences.values).length > 0) {
      return "admitted credential or provider binding cannot be revalidated";
    }
    return undefined;
  }

  #executeAdmission(admission: AcceptedRuntimeSubmission): Promise<RuntimeFileExecutionResult> {
    const existing = this.#executions.get(admission);
    if (existing) return existing;

    const frozen = admission.frozenSelection?.execution as unknown as
      | FrozenFileSelection
      | undefined;
    if (this.#grants && !frozen?.grantAuthority) {
      admission.generationLease?.release();
      return Promise.resolve({
        status: "invalid",
        error: "admitted grant authority is unavailable",
      });
    }
    const retained = admission.generationLease?.generation;
    const generations =
      typeof this.#generations === "function" ? this.#generations() : this.#generations;
    if (
      retained &&
      frozen &&
      generations &&
      retained.graph.revision !== frozen.executionIdentity.generation
    ) {
      try {
        const packages =
          frozen.pluginPackages ??
          generations
            .snapshot(frozen.executionIdentity.generation)
            .graph.packages.map(({ review }) => review.sha256)
            .toSorted();
        if (
          JSON.stringify(packages) !==
          JSON.stringify(retained.graph.packages.map(({ review }) => review.sha256).toSorted())
        )
          throw new Error("admitted plugin generation is incompatible");
      } catch (error) {
        admission.generationLease?.release();
        return Promise.resolve({
          status: "invalid",
          error:
            error instanceof Error ? error.message : "admitted plugin generation is unavailable",
        });
      }
    }
    const selection =
      frozen?.selection ??
      this.#skillSelections.get(admission) ??
      this.#captureSelection(admission);
    this.#skillSelections.set(admission, selection);

    const created = Promise.resolve()
      .then(async () => {
        const profileId = admission.profile.profile.profileId;
        if (profileId !== admission.profileId) {
          throw new TypeError("admitted profile identity does not match its snapshot");
        }
        const execution =
          (frozen
            ? {
                ...frozen.executionIdentity,
                generation:
                  admission.generationLease?.generation.graph.revision ??
                  frozen.executionIdentity.generation,
              }
            : undefined) ??
          Object.freeze({
            profileId,
            runId: randomUUID(),
            generation: randomUUID(),
            configRevision: configRevision(
              admission.profile,
              selection.settingsRevision,
              this.#workspaceIdentity ?? "",
            ),
          });
        const originalStore =
          this.#originalsDirectory === undefined
            ? undefined
            : createOriginalStore({
                directory: this.#originalsDirectory,
                scope: admission.scope,
                journal: this.#journal,
              });
        const capturedSkills: CapturedSkillInstructions = frozen
          ? {
              status: frozen.skillStatus,
              skills: frozen.skills,
              hasCurrentAuthority: () => {
                try {
                  if (
                    frozen.skills.length > 0 &&
                    this.#grants &&
                    (!frozen.grantAuthority ||
                      !this.#grants.current(execution.profileId, frozen.grantAuthority))
                  )
                    return false;
                  for (const skill of frozen.skills) {
                    const revoked: unknown = this.#owner.isRevokedNow(skill.source.grantId);
                    if (revoked !== false) return false;
                  }
                  return frozen.skillStatus === "ready";
                } catch {
                  return false;
                }
              },
              isCurrent: async () => {
                try {
                  for (const skill of frozen.skills) {
                    const revoked: unknown = await this.#owner.isRevoked(skill.source.grantId);
                    const revokedNow: unknown = this.#owner.isRevokedNow(skill.source.grantId);
                    if (revoked !== false || revokedNow !== false) return false;
                  }
                  if (
                    frozen.skills.length > 0 &&
                    this.#grants &&
                    (!frozen.grantAuthority ||
                      !this.#grants.current(execution.profileId, frozen.grantAuthority))
                  )
                    return false;
                  return frozen.skillStatus === "ready";
                } catch {
                  return false;
                }
              },
            }
          : selection.disabledSkillIds.length > 0
            ? unavailableSkillInstructions()
            : await captureSkillInstructions({
                workspaceRoot: this.#workspaceRoot,
                selectedSkillIds: selection.selectedSkillIds,
                policy: this.#policy,
                owner: this.#owner,
              });
        const skillInstructions: RuntimeSkillInstructions = Object.freeze({
          ...capturedSkills,
          skills: Object.freeze(
            capturedSkills.skills.map((skill) =>
              registerSelectedSkillSnapshot(Object.freeze({ ...skill, execution })),
            ),
          ),
        });
        const listed = unattendedGrantIds(admission, frozen?.grantAuthority !== undefined);
        const ruleFiles = await loadRuleFiles(
          frozen?.workspaceRoot ?? this.#workspaceRoot,
          parseRuleFileSetting(
            contextSettings(admission.profile.profile.sections.context.values).ruleFiles,
          ) ?? [],
        );
        const skillSources =
          skillInstructions.status === "ready"
            ? skillInstructions.skills.map((skill) => ({
                skillId: skill.skillId,
                skillDirectory: skill.source.skillDirectory,
                sourceFile: skill.source.skillFile,
                grantId: skill.source.grantId,
                directoryIdentity: skill.source.directoryIdentity,
              }))
            : [];
        const addressServices = runToolsFor(this.#journal)?.addresses;
        const addressRun = addressServices?.runtime
          ? addressRunFor({
              services: addressServices,
              journal: this.#journal,
              scope: admission.scope,
              originals: originalStore,
              execution,
              sessionKey: todoSessionKey(admission.scope.identity),
              child: admission.receipt.queue?.enqueue.child?.snapshot,
              profile: admission.profile,
              policy: frozen?.policy ?? this.#policy,
              root: frozen?.workspaceRoot ?? this.#workspaceRoot,
              skills: skillInstructions.skills,
              skillFiles: createSkillFiles(skillSources, (grantId) =>
                this.#owner.isRevokedNow(grantId),
              ),
              ruleFiles: Promise.resolve(ruleFiles),
              attended:
                admission.receipt.queue?.enqueue.child === undefined && listed === undefined,
              ...(this.#grants && frozen?.grantAuthority
                ? {
                    consent: {
                      execution,
                      authority: frozen.grantAuthority,
                      grants: listed ? restrictGrants(this.#grants, listed) : this.#grants,
                    },
                  }
                : {}),
            })
          : undefined;
        const tools = await createRootedFileTools({
          directories: frozen?.directories ?? [],
          root: frozen?.workspaceRoot ?? this.#workspaceRoot,
          execution,
          scope: admission.scope,
          policy: frozen?.policy ?? this.#policy,
          owner: this.#owner,
          journal: this.#journal,
          ...(this.#grants && frozen?.grantAuthority
            ? {
                consent: {
                  enforcement: listed ? restrictGrants(this.#grants, listed) : this.#grants,
                  authority: frozen.grantAuthority,
                },
              }
            : {}),
          skillSources,
          ...(originalStore === undefined ? {} : { originalStore }),
          // Only a run the person is talking to may ask them questions: not a child agent, not a
          // pre-approved unattended run.
          askUser:
            admission.receipt.queue?.enqueue.child === undefined &&
            listed === undefined &&
            runToolsFor(this.#journal)?.asks.settings.enabled === true,
          // The run's view of meta addresses, fixed now: a setting changed later does not reach it.
          ...(addressRun && addressServices?.runtime
            ? { addresses: { runtime: addressServices.runtime, run: addressRun } }
            : {}),
        });
        return Object.freeze({
          status: "admitted" as const,
          admission,
          tools,
          execution,
          ...(frozen?.customization ? { customization: frozen.customization } : {}),
          ...(frozen?.grantAuthority ? { grantAuthority: frozen.grantAuthority } : {}),
          commandAuthorityAvailable: frozen?.commandAuthorityAvailable === true,
          skillInstructions,
          ruleFiles,
          ...(addressRun && addressServices?.runtime
            ? { addressInstructions: addressServices.runtime.instructions(addressRun) }
            : {}),
          directories: frozen?.directories ?? [],
          ...(tools.skillResources ? { skillResources: tools.skillResources } : {}),
        });
      })
      .catch((error: unknown) => {
        admission.generationLease?.release();
        throw error;
      });
    this.#executions.set(admission, created);
    return created;
  }

  #captureSelection(
    admission: Pick<AcceptedRuntimeSubmission, "profile" | "skillSettingsSnapshot">,
  ) {
    if (this.#selectedSkillIds !== undefined && this.#selectedSkillIds.length === 0) {
      return Object.freeze({
        selectedSkillIds: Object.freeze([]),
        disabledSkillIds: Object.freeze([]),
        settingsRevision: 0,
      });
    }
    if (!this.#skillSettings || !this.#workspaceIdentity) {
      return Object.freeze({
        selectedSkillIds: this.#selectedSkillIds ?? Object.freeze([]),
        disabledSkillIds: Object.freeze([]),
        settingsRevision: 0,
      });
    }
    const settings = admission.skillSettingsSnapshot;
    if (!settings) throw new TypeError("admitted Skill settings snapshot is unavailable");
    const profileId = admission.profile.profile.profileId;
    const profileRevision = admission.profile.revisions.find(
      (revision) => revision.profileId === profileId && revision.status === "available",
    );
    if (!profileRevision || profileRevision.status !== "available")
      throw new TypeError("admitted profile revision is unavailable");
    const effective = resolveEffectiveSkillSettings({
      snapshot: settings,
      workspaceIdentity: this.#workspaceIdentity,
      profileId,
      profileRevision: profileRevision.revision,
      profileSkills: admission.profile.profile.sections.skills,
      ...(this.#selectedSkillIds === undefined ? {} : { cliSelection: this.#selectedSkillIds }),
    });
    return Object.freeze({
      selectedSkillIds: effective.enabledSkillIds,
      disabledSkillIds: effective.disabledSkillIds,
      settingsRevision: settings.revision,
    });
  }
}
