import { resolveChildWork } from "../profiles/child-work.ts";
import type { ChildAdmissionRecord } from "../storage/child-work.ts";
import type {
  ChildCompaction,
  ChildModelRef,
  ChildRoleBinding,
} from "../../../protocol/src/child-work-contract.ts";
import { isDeepStrictEqual } from "node:util";
import type { JournalScope, JournalFrozenSelection } from "../storage/journal.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ManagedFileToolPort } from "../tools/managed-files/types.ts";
import type { ProfileAdmissionSnapshot } from "../profiles/drafts/types.ts";
import { type AcceptedRuntimeSubmission } from "./admission.ts";
import type { FileExecutionContext, FrozenFileSelection } from "./file-execution-context.ts";
import { effectiveContext } from "../profiles/context-settings.ts";
import { withinOffered } from "./child-role-files.ts";
import { executeAdmission } from "./file-execution-admit.ts";
import type { RuntimeFileExecutionResult } from "./file-execution.ts";

/** Internal child admission consumes the original snapshot, never today's editable profile. */
export async function admitChild(
  ctx: FileExecutionContext,
  input: {
    readonly parent: Extract<RuntimeFileExecutionResult, { status: "admitted" }>;
    readonly role: ChildRoleBinding;
    /** The provider binding to run on in place of the role's own (a fallback attempt). */
    readonly binding?: ChildModelRef;
    /** An isolated child's own checkout: its file tools are rooted here and it runs commands only when `isolatedCommands` allows. */
    readonly workspaceRoot?: string;
    /** The user lets an isolated child ask to run commands, each approved, in its own copy. */
    readonly isolatedCommands?: boolean;
    /** The child's own compaction, laid over the parent's context settings. */
    readonly contextOverride?: ChildCompaction;
    readonly scope: JournalScope;
    readonly message: ControlValue;
    readonly record: ChildAdmissionRecord;
  },
): Promise<Extract<RuntimeFileExecutionResult, { status: "admitted" }>> {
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
  if (!withinOffered(role, configured.roles))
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
        context: {
          ...parent.admission.profile.profile.sections.context,
          values: effectiveContext(
            parent.admission.profile.profile.sections.context.values,
            input.contextOverride,
          ),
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
  if (!ctx.checkResumeBindings || !(await ctx.checkResumeBindings(profile)))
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
              ? allowed.has("read") ||
                allowed.has("search") ||
                allowed.has("workspace_search") ||
                allowed.has("glob")
              : allowed.has(operation),
          ),
        })),
    },
    commandAuthorityAvailable:
      frozen.commandAuthorityAvailable === true &&
      allowed.has("command") &&
      (input.workspaceRoot === undefined || input.isolatedCommands === true),
    skills: [],
    skillStatus: "ready",
    selection: { ...frozen.selection, selectedSkillIds: [], disabledSkillIds: [] },
  };
  const frozenSelection: JournalFrozenSelection = {
    profile,
    execution: childExecution as unknown as ControlValue,
  };
  const ceiling = parent.admission.receipt.queue?.enqueue.references["admissionCeiling"];
  const transition = await ctx.journal.admit({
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
  const result = await executeAdmission(ctx, admission);
  if (result.status !== "admitted")
    throw new Error("child admission could not retain its execution");
  const tools: ManagedFileToolPort = {
    read: async (request) =>
      allowed.has("read") ? result.tools.read(request) : { status: "denied", reason: "policy" },
    search: async (request) =>
      allowed.has("search") ? result.tools.search(request) : { status: "denied", reason: "policy" },
    workspaceSearch: async (request, signal) =>
      allowed.has("workspace_search")
        ? result.tools.workspaceSearch(request, signal)
        : { status: "denied", reason: "policy" },
    glob: async (request, signal) =>
      allowed.has("glob")
        ? result.tools.glob(request, signal)
        : { status: "denied", reason: "policy" },
    edit: async (request) =>
      allowed.has("edit") ? result.tools.edit(request) : { status: "denied", reason: "policy" },
    ...(allowed.has("write") && result.tools.write ? { write: result.tools.write } : {}),
    ...(result.tools.writeTier ? { writeTier: result.tools.writeTier } : {}),
  };
  return Object.freeze({
    ...result,
    // After explicit Resume only the parent's rebound customization names live registrations.
    ...(parent.customization === undefined ? {} : { customization: parent.customization }),
    tools: Object.freeze(tools),
  });
}
