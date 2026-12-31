import { createRootedFileTools } from "../tools/added-roots.ts";
import { addressRunFor } from "../addresses/run.ts";
import { createSkillFiles } from "../addresses/skill-files.ts";
import { todoSessionKey } from "../tools/todo.ts";
import { loadConfiguredRuleFiles } from "../context/rule-files.ts";
import { environmentLine } from "../context/system-sections.ts";
import { skillList } from "../skills/skill-list.ts";
import { workspaceTree } from "../context/workspace-tree.ts";
import { contextSettings } from "../profiles/context-settings.ts";
import { randomUUID } from "node:crypto";
import { createOriginalStore } from "../artifacts/originals.ts";
import { registerSelectedSkillSnapshot } from "../usage/contributors.ts";
import { runToolsFor } from "../agent/run-tools.ts";
import { askDialog } from "../tools/dialog.ts";
import { createEnvFileGate } from "../tools/env-files.ts";
import { restrictGrants } from "../service/unattended-grants.ts";
import { unattendedGrantIds } from "./admission-ceiling.ts";
import { type AcceptedRuntimeSubmission } from "./admission.ts";
import {
  type CapturedSkillInstructions,
  type RuntimeSkillInstructions,
  captureSkillInstructions,
  unavailableSkillInstructions,
} from "./file-execution-skills.ts";
import {
  captureSelection,
  switchedOffSkills,
  configRevision,
  type FileExecutionContext,
  type FrozenFileSelection,
} from "./file-execution-context.ts";
import type { RuntimeFileExecutionResult } from "./file-execution.ts";

export function executeAdmission(
  ctx: FileExecutionContext,
  admission: AcceptedRuntimeSubmission,
): Promise<RuntimeFileExecutionResult> {
  const existing = ctx.executions.get(admission);
  if (existing) return existing;

  const frozen = admission.frozenSelection?.execution as unknown as FrozenFileSelection | undefined;
  if (ctx.grants && !frozen?.grantAuthority) {
    admission.generationLease?.release();
    return Promise.resolve({
      status: "invalid",
      error: "admitted grant authority is unavailable",
    });
  }
  const retained = admission.generationLease?.generation;
  const generations = typeof ctx.generations === "function" ? ctx.generations() : ctx.generations;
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
        error: error instanceof Error ? error.message : "admitted plugin generation is unavailable",
      });
    }
  }
  const selection =
    frozen?.selection ?? ctx.skillSelections.get(admission) ?? captureSelection(ctx, admission);
  ctx.skillSelections.set(admission, selection);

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
            ctx.workspaceIdentity ?? "",
          ),
        });
      const originalStore =
        ctx.originalsDirectory === undefined
          ? undefined
          : createOriginalStore({
              directory: ctx.originalsDirectory,
              scope: admission.scope,
              journal: ctx.journal,
            });
      const authorityLapsed = (): boolean =>
        frozen !== undefined &&
        frozen.skills.length > 0 &&
        ctx.grants !== undefined &&
        (!frozen.grantAuthority || !ctx.grants.current(execution.profileId, frozen.grantAuthority));
      const capturedSkills: CapturedSkillInstructions = frozen
        ? {
            status: frozen.skillStatus,
            skills: frozen.skills,
            hasCurrentAuthority: () => {
              try {
                if (authorityLapsed()) return false;
                for (const skill of frozen.skills) {
                  const revoked: unknown = ctx.owner.isRevokedNow(skill.source.grantId);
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
                  const revoked: unknown = await ctx.owner.isRevoked(skill.source.grantId);
                  const revokedNow: unknown = ctx.owner.isRevokedNow(skill.source.grantId);
                  if (revoked !== false || revokedNow !== false) return false;
                }
                if (authorityLapsed()) return false;
                return frozen.skillStatus === "ready";
              } catch {
                return false;
              }
            },
          }
        : selection.disabledSkillIds.length > 0
          ? unavailableSkillInstructions()
          : await captureSkillInstructions({
              workspaceRoot: ctx.workspaceRoot,
              selectedSkillIds: selection.selectedSkillIds,
              policy: ctx.policy,
              owner: ctx.owner,
              requireAll: ctx.selectedSkillIds !== undefined,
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
      const contextValues = contextSettings(admission.profile.profile.sections.context.values);
      const workspaceRoot = frozen?.workspaceRoot ?? ctx.workspaceRoot;
      const ruleFiles = await loadConfiguredRuleFiles(workspaceRoot, contextValues);
      const layout =
        contextValues.workspaceTree === "off"
          ? ""
          : await workspaceTree(workspaceRoot, contextValues.workspaceTree);
      const environment =
        contextValues.environmentLine === "on" ? await environmentLine(workspaceRoot) : "";
      let skills = "";
      // An empty launch selection (`ctx.selectedSkillIds`) switches skills off altogether.
      if (contextValues.skillList === "on" && ctx.selectedSkillIds?.length !== 0) {
        const off = switchedOffSkills(ctx, admission);
        skills = await skillList({
          workspaceRoot,
          grants: (frozen?.policy ?? ctx.policy).grants,
          omit: (id) => off(id) || selection.selectedSkillIds.includes(id),
        });
      }
      const environmentSection = [skills, environment].filter(Boolean).join("\n\n");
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
      const runTools = runToolsFor(ctx.journal);
      const addressServices = runTools?.addresses;
      // Only a run the person is talking to may put a question to them: not a child agent, not a
      // pre-approved unattended run.
      const attended = admission.receipt.queue?.enqueue.child === undefined && listed === undefined;
      let hasWriteTool = false;
      const addressRun = addressServices?.runtime
        ? addressRunFor({
            services: addressServices,
            journal: ctx.journal,
            scope: admission.scope,
            originals: originalStore,
            execution,
            sessionKey: todoSessionKey(admission.scope.identity),
            child: admission.receipt.queue?.enqueue.child?.snapshot,
            profile: admission.profile,
            policy: frozen?.policy ?? ctx.policy,
            root: frozen?.workspaceRoot ?? ctx.workspaceRoot,
            workspaceIdentity: ctx.workspaceIdentity,
            skills: skillInstructions.skills,
            skillFiles: createSkillFiles(skillSources, (grantId) =>
              ctx.owner.isRevokedNow(grantId),
            ),
            ruleFiles: Promise.resolve(ruleFiles),
            writeTool: () => hasWriteTool,
            attended,
            ...(ctx.grants && frozen?.grantAuthority
              ? {
                  consent: {
                    execution,
                    authority: frozen.grantAuthority,
                    grants: listed ? restrictGrants(ctx.grants, listed) : ctx.grants,
                  },
                }
              : {}),
          })
        : undefined;
      const envFiles = createEnvFileGate(
        attended && runTools
          ? {
              workspace: frozen?.workspaceRoot ?? ctx.workspaceRoot,
              ask: async (spec, signal) => {
                const sink = runTools.sinkFor(admission.scope);
                if (sink === undefined) return { outcome: "unavailable", selected: [], text: null };
                return askDialog({
                  broker: runTools.asks,
                  sink,
                  identity: admission.scope.identity,
                  origin: { id: "env-files", origin: "runtime" },
                  spec,
                  timeoutAnswersNothing: true,
                  ...(signal ? { signal } : {}),
                });
              },
            }
          : {},
      );
      const tools = await createRootedFileTools({
        envFiles,
        directories: frozen?.directories ?? [],
        root: frozen?.workspaceRoot ?? ctx.workspaceRoot,
        execution,
        scope: admission.scope,
        policy: frozen?.policy ?? ctx.policy,
        owner: ctx.owner,
        journal: ctx.journal,
        ...(ctx.grants && frozen?.grantAuthority
          ? {
              consent: {
                enforcement: listed ? restrictGrants(ctx.grants, listed) : ctx.grants,
                authority: frozen.grantAuthority,
              },
            }
          : {}),
        skillSources,
        ...(originalStore === undefined ? {} : { originalStore }),
        askUser: attended && runTools?.asks.settings.enabled === true,
        // The run's view of meta addresses, fixed now: a setting changed later does not reach it.
        ...(addressRun && addressServices?.runtime
          ? { addresses: { runtime: addressServices.runtime, run: addressRun } }
          : {}),
      });
      hasWriteTool = tools.write !== undefined;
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
        folderRules: {
          root: workspaceRoot,
          below: (folders: readonly string[]) =>
            loadConfiguredRuleFiles(workspaceRoot, contextValues, process.env, {
              folders,
              loaded: ruleFiles.text,
            }),
        },
        ...(layout === "" ? {} : { workspaceTree: layout }),
        ...(environmentSection === "" ? {} : { environment: environmentSection }),
        ...(addressRun && addressServices?.runtime
          ? {
              addressInstructions: addressServices.runtime.instructions(addressRun),
              addressKinds: addressServices.runtime.describe(addressRun).map((row) => row.kind),
            }
          : {}),
        directories: frozen?.directories ?? [],
        ...(frozen?.mcpInstructions ? { mcpInstructions: frozen.mcpInstructions } : {}),
        ...(tools.skillResources ? { skillResources: tools.skillResources } : {}),
      });
    })
    .catch((error: unknown) => {
      admission.generationLease?.release();
      throw error;
    });
  ctx.executions.set(admission, created);
  return created;
}
