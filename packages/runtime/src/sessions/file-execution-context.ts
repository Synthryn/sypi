import { type PluginCustomizationResolution } from "../profiles/customization.ts";
import { createHash } from "node:crypto";
import type { Journal } from "../storage/journal.ts";
import type { PluginGenerationRegistry } from "../plugins/generations.ts";
import type { AuthoritySnapshot } from "../permissions/grants.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import type {
  ManagedFileExecution,
  ManagedFileOwnerPort,
  ManagedFileUserPolicy,
} from "../tools/managed-files/types.ts";
import type { ProfileAdmissionSnapshot } from "../profiles/drafts/types.ts";
import {
  projectIdentity,
  resolveEffectiveSkillSettings,
  type SkillSettingsStore,
} from "../skills/settings.ts";
import { type AcceptedRuntimeSubmission } from "./admission.ts";
import { type RuntimeSkillInstruction } from "./file-execution-skills.ts";
import type { RuntimeFileExecutionResult } from "./file-execution.ts";

export function copyPolicy(policy: ManagedFileUserPolicy): ManagedFileUserPolicy {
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

export function configRevision(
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

export interface FrozenFileSelection {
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
  /** The notes the profile's connected MCP servers sent, when the user lets them join the instructions. */
  readonly mcpInstructions?: string;
}
/** What the admission functions share: the owner's configuration and the per-admission caches. */
export interface FileExecutionContext {
  readonly workspaceRoot: string;
  readonly originalsDirectory: string | undefined;
  readonly policy: ManagedFileUserPolicy;
  readonly owner: ManagedFileOwnerPort;
  readonly journal: Journal;
  readonly selectedSkillIds: readonly string[] | undefined;
  readonly skillSettings: SkillSettingsStore | undefined;
  readonly workspaceIdentity: string | undefined;
  readonly grants: GrantEnforcement | undefined;
  readonly generations:
    | PluginGenerationRegistry
    | (() => PluginGenerationRegistry | undefined)
    | undefined;
  readonly checkResumeBindings:
    | ((profile: ProfileAdmissionSnapshot) => Promise<boolean>)
    | undefined;
  readonly skillSelections: WeakMap<
    AcceptedRuntimeSubmission,
    {
      readonly selectedSkillIds: readonly string[];
      readonly disabledSkillIds: readonly string[];
      readonly settingsRevision: number;
    }
  >;
  // Admission reuses its result object for an identical reconnect, pinning one tool owner/run.
  readonly executions: WeakMap<AcceptedRuntimeSubmission, Promise<RuntimeFileExecutionResult>>;
}

/** Whether the admitted skill settings switch a skill off, selected or not. */
export function switchedOffSkills(
  ctx: FileExecutionContext,
  admission: Pick<AcceptedRuntimeSubmission, "skillSettingsSnapshot">,
): (skillId: string) => boolean {
  const settings = admission.skillSettingsSnapshot;
  if (!settings || !ctx.workspaceIdentity) return () => false;
  const project = settings.projects[projectIdentity(ctx.workspaceIdentity)];
  return (id) => (project?.enabled?.[id] ?? settings.global.enabled[id]) === false;
}

export function captureSelection(
  ctx: FileExecutionContext,
  admission: Pick<AcceptedRuntimeSubmission, "profile" | "skillSettingsSnapshot">,
) {
  if (ctx.selectedSkillIds !== undefined && ctx.selectedSkillIds.length === 0) {
    return Object.freeze({
      selectedSkillIds: Object.freeze([]),
      disabledSkillIds: Object.freeze([]),
      settingsRevision: 0,
    });
  }
  if (!ctx.skillSettings || !ctx.workspaceIdentity) {
    return Object.freeze({
      selectedSkillIds: ctx.selectedSkillIds ?? Object.freeze([]),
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
    workspaceIdentity: ctx.workspaceIdentity,
    profileId,
    profileRevision: profileRevision.revision,
    profileSkills: admission.profile.profile.sections.skills,
    ...(ctx.selectedSkillIds === undefined ? {} : { cliSelection: ctx.selectedSkillIds }),
  });
  return Object.freeze({
    selectedSkillIds: effective.enabledSkillIds,
    disabledSkillIds: effective.disabledSkillIds,
    settingsRevision: settings.revision,
  });
}
