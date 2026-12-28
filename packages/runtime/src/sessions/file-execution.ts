import { readsWorkspace } from "../addresses/run.ts";
import { type RuleFiles } from "../context/rule-files.ts";
import { resolveChildWork } from "../profiles/child-work.ts";
import {
  restorePluginCustomization,
  type PluginCustomizationResolution,
} from "../profiles/customization.ts";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { runToolsFor } from "../agent/run-tools.ts";
import type { Journal, JournalScope, JournalFrozenSelection } from "../storage/journal.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type { PluginGenerationRegistry } from "../plugins/generations.ts";
import type { AuthoritySnapshot } from "../permissions/grants.ts";
import type { GrantEnforcement } from "../service/grants.ts";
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
  captureSelection,
  configRevision,
  copyPolicy,
  type FileExecutionContext,
  type FrozenFileSelection,
} from "./file-execution-context.ts";
import { executeAdmission } from "./file-execution-admit.ts";
import { admitChild } from "./file-execution-child.ts";
import {
  type CapturedSkillInstructions,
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
      /** Reads the rule files of workspace subfolders once the run has used files there. */
      readonly folderRules?: {
        readonly root: string;
        below(folders: readonly string[]): Promise<RuleFiles>;
      };
      /** The workspace layout read at admission when the profile asks for it. */
      readonly workspaceTree?: string;
      /** The kinds of meta address this run can use, as the model's instructions list them. */
      readonly addressInstructions?: string;
      /** Names of the address kinds this run can use. */
      readonly addressKinds?: readonly string[];
      /** The date, working folder, platform and branch line, when the profile keeps it on. */
      readonly environment?: string;
      /** Added workspace roots this run was admitted with; the instructions name them. */
      readonly directories?: readonly string[];
      /** What the profile's connected MCP servers said about using them, when the user allows it. */
      readonly mcpInstructions?: string;
    }
  | Exclude<RuntimeSubmissionAdmissionResult, { readonly status: "admitted" }>;

/** Internal runtime owner; authority is supplied at bootstrap, never by a submission. */
export class RuntimeFileExecutionOwner {
  readonly #admission: RuntimeSubmissionAdmission;
  readonly #ctx: FileExecutionContext;
  readonly #captureCustomization:
    | ((profile: ProfileAdmissionSnapshot) => PluginCustomizationResolution)
    | undefined;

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
    /** The MCP servers' usage notes for the profile, `""` when none or when the user keeps them out. */
    readonly mcpInstructions?: (profileId: string) => string;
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
    this.#captureCustomization = input.captureCustomization;
    if (input.skillSettings && (!input.workspaceIdentity || !isAbsolute(input.workspaceIdentity)))
      throw new TypeError("Skill settings require the canonical workspace identity");
    if (
      input.selectedSkillIds !== undefined &&
      (!Array.isArray(input.selectedSkillIds) ||
        input.selectedSkillIds.some((id) => typeof id !== "string"))
    ) {
      throw new TypeError("selected Skill IDs must be strings");
    }
    this.#ctx = {
      workspaceRoot: input.workspaceRoot,
      originalsDirectory: input.originalsDirectory,
      policy: copyPolicy(input.policy),
      owner: input.owner,
      journal: input.journal,
      selectedSkillIds:
        input.selectedSkillIds === undefined
          ? undefined
          : Object.freeze([...new Set(input.selectedSkillIds)]),
      skillSettings: input.skillSettings,
      workspaceIdentity: input.workspaceIdentity,
      grants: input.grants,
      generations: input.generations,
      checkResumeBindings: input.checkResumeBindings,
      skillSelections: new WeakMap(),
      executions: new WeakMap(),
    };
    this.#admission = new RuntimeSubmissionAdmission({
      profiles: input.profiles,
      journal: input.journal,
      ...(input.generations ? { generations: input.generations } : {}),
      captureExecution: async (profile, skillSettingsSnapshot, generation) => {
        resolveChildWork(profile.profile.sections.pluginConfiguration.values["hostChildWork"]);
        const customization = input.captureCustomization?.(profile);
        const selection = captureSelection(this.#ctx, {
          profile,
          ...(skillSettingsSnapshot === undefined ? {} : { skillSettingsSnapshot }),
        });
        const authority = await this.#ctx.grants?.capture(profile.profile.profileId);
        const captured =
          selection.disabledSkillIds.length > 0
            ? unavailableSkillInstructions()
            : await captureSkillInstructions({
                workspaceRoot: this.#ctx.workspaceRoot,
                selectedSkillIds: selection.selectedSkillIds,
                policy: this.#ctx.policy,
                owner: this.#ctx.owner,
                requireAll: this.#ctx.selectedSkillIds !== undefined,
                ...(this.#ctx.grants && authority
                  ? {
                      canRead: (path: string) =>
                        this.#ctx.grants?.match(profile.profile.profileId, authority, {
                          family: "file",
                          operation: "read",
                          path,
                        }) !== undefined,
                    }
                  : {}),
              });
        if (authority && !this.#ctx.grants?.current(profile.profile.profileId, authority))
          throw new Error("profile authority changed during file admission");
        const directories = (await input.addedRoots?.()) ?? [];
        const mcpInstructions = input.mcpInstructions?.(profile.profile.profileId) ?? "";
        const frozen: FrozenFileSelection = {
          workspaceRoot: this.#ctx.workspaceRoot,
          ...(customization ? { customization } : {}),
          workspaceIdentity: this.#ctx.workspaceIdentity ?? null,
          ...(authority ? { grantAuthority: authority } : {}),
          commandAuthorityAvailable:
            input.commandPolicyConfigured === true ||
            authority?.grants.some(
              (grant) =>
                grant.profileId === profile.profile.profileId &&
                grant.status === "active" &&
                grant.selector.family === "command" &&
                (grant.scope.kind === "all-workspaces" ||
                  grant.scope.workspaceId === this.#ctx.workspaceIdentity),
            ) === true,
          executionIdentity: Object.freeze({
            profileId: profile.profile.profileId,
            runId: randomUUID(),
            generation: generation?.generation.graph.revision ?? randomUUID(),
            configRevision: configRevision(
              profile,
              selection.settingsRevision,
              this.#ctx.workspaceIdentity ?? "",
            ),
          }),
          ...(generation
            ? {
                pluginPackages: generation.generation.graph.packages
                  .map(({ review }) => review.sha256)
                  .toSorted(),
              }
            : {}),
          policy: this.#ctx.policy,
          selection,
          skills: captured.skills,
          skillStatus: captured.status,
          ...(directories.length === 0 ? {} : { directories }),
          ...(mcpInstructions === "" ? {} : { mcpInstructions }),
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
    const services = runToolsFor(this.#ctx.journal)?.addresses;
    return services?.runtime?.instructions({
      profileId: profile.profile.profileId,
      writes: services.writes,
      settingsWrites: services.settingsWrites,
      workspaceReadable: readsWorkspace(this.#ctx.policy, this.#ctx.workspaceRoot),
      attended: true,
      writeTool: this.#ctx.policy.grants.some((grant) => grant.operations.includes("write")),
      skills: skills.map((skill) => ({ id: skill.skillId, text: "" })),
    });
  }

  async capturePreviewSkills(
    selectedSkillIds: readonly string[],
    profileId?: string,
  ): Promise<CapturedSkillInstructions> {
    const authority =
      profileId === undefined ? undefined : await this.#ctx.grants?.capture(profileId);
    const captured = await captureSkillInstructions({
      workspaceRoot: this.#ctx.workspaceRoot,
      selectedSkillIds,
      policy: this.#ctx.policy,
      owner: this.#ctx.owner,
      ...(this.#ctx.grants && authority && profileId !== undefined
        ? {
            canRead: (path: string) =>
              this.#ctx.grants?.match(profileId, authority, {
                family: "file",
                operation: "read",
                path,
              }) !== undefined,
          }
        : {}),
    });
    if (authority && profileId !== undefined && !this.#ctx.grants?.current(profileId, authority))
      return unavailableSkillInstructions();
    return captured;
  }

  submit(
    input: RuntimeSubmissionInput,
    profileDraftClientId?: string,
    captured?: CapturedSubmissionConfiguration,
  ): Promise<RuntimeFileExecutionResult> {
    if (this.#ctx.skillSettings && this.#ctx.workspaceIdentity) {
      try {
        if (canonicalSkillProjectIdentity(this.#ctx.workspaceRoot) !== this.#ctx.workspaceIdentity)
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
          result.status === "admitted" ? executeAdmission(this.#ctx, result.admission) : result,
        );
    if (captured) return admit(captured.skillSettings);
    if (
      !this.#ctx.skillSettings ||
      (this.#ctx.selectedSkillIds !== undefined && this.#ctx.selectedSkillIds.length === 0)
    ) {
      return admit();
    }
    try {
      return this.#ctx.skillSettings.withSnapshot((settings) => admit(settings));
    } catch (error) {
      return Promise.resolve({
        status: "invalid",
        error: error instanceof Error ? error.message : "Skill settings are unavailable",
      });
    }
  }

  forget(scope: JournalScope): void {
    this.#admission.forget(scope);
  }

  admitChild(input: Parameters<typeof admitChild>[1]): ReturnType<typeof admitChild> {
    return admitChild(this.#ctx, input);
  }
  /** Rebuilds tools for explicit Resume without resolving today's profile or Skill settings. */
  async rehydrate(scope: JournalScope): Promise<RuntimeFileExecutionResult> {
    if ((await this.#ctx.journal.readSubmission(scope))?.queue?.enqueue.child)
      return {
        status: "invalid",
        error: "child runs cannot be resumed; admit a new root explicitly",
      };
    const result = await this.#admission.rehydrate(scope, (frozen) => this.#revalidate(frozen));
    if (result.status !== "admitted") return result;
    try {
      const executed = await executeAdmission(this.#ctx, result.admission);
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
      context.workspaceRoot !== this.#ctx.workspaceRoot ||
      context.workspaceIdentity !== (this.#ctx.workspaceIdentity ?? null)
    )
      return "frozen workspace is unavailable";
    if (context.skillStatus !== "ready") return "admitted Skill snapshot is unavailable";
    if (context.executionIdentity.profileId !== frozen.profile.profile.profileId)
      return "admitted execution identity is unavailable";
    if (this.#ctx.grants) await this.#ctx.grants.capture(context.executionIdentity.profileId);
    if (
      this.#ctx.grants &&
      (!context.grantAuthority ||
        !this.#ctx.grants.current(context.executionIdentity.profileId, context.grantAuthority))
    )
      return "admitted persistent authority is unavailable";
    for (const grant of context.policy.grants) {
      const current = this.#ctx.policy.grants.find((candidate) => candidate.id === grant.id);
      const revoked: unknown = await this.#ctx.owner.isRevoked(grant.id);
      const revokedNow: unknown = this.#ctx.owner.isRevokedNow(grant.id);
      if (
        !current ||
        current.directory !== grant.directory ||
        grant.operations.some((operation) => !current.operations.includes(operation)) ||
        revoked !== false ||
        revokedNow !== false
      )
        return "admitted grant was revoked or is unavailable";
    }
    if (this.#ctx.checkResumeBindings) {
      if (!(await this.#ctx.checkResumeBindings(frozen.profile)))
        return "admitted credential or provider binding was revoked or is unavailable";
    } else if (Object.keys(frozen.profile.profile.sections.authReferences.values).length > 0) {
      return "admitted credential or provider binding cannot be revalidated";
    }
    return undefined;
  }
}
