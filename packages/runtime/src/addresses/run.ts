import { isAbsolute } from "node:path";
import type { ChildWorkSnapshot } from "../../../protocol/src/child-work-contract.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import type { OriginalStore } from "../artifacts/originals.ts";
import type { RuleFiles } from "../context/rule-files.ts";
import { inside } from "../context/added-root-policy.ts";
import type { ProfileAdmissionSnapshot } from "../profiles/drafts/types.ts";
import type { JournalEffect } from "../storage/journal/types.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import type { ManagedFileExecution, ManagedFileUserPolicy } from "../tools/managed-files/types.ts";
import type { AddressServices } from "./services.ts";
import type { SkillFiles } from "./skill-files.ts";
import type { AddressConsent, AddressEntry, AddressRun, SettingEntry } from "./types.ts";
import { isControlObject } from "../../../protocol/src/value-guards.ts";

const SECRETISH = /secret|token|password|passphrase|credential|api.?key|private.?key/iu;
const MAX_OUTPUTS = 64;

const asText = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? "");

/** The admitted profile's section values as settings; credential-like entries show only that they are set. */
export function profileSettings(profile: ProfileAdmissionSnapshot): SettingEntry[] {
  const source = `profile ${profile.profile.profileId}`;
  return Object.entries(profile.profile.sections)
    .filter(([section]) => section !== "authReferences")
    .flatMap(([section, definition]) =>
      Object.entries((definition as { values?: Record<string, unknown> }).values ?? {}).map(
        ([key, value]) => ({
          key: `${section}.${key}`,
          value: SECRETISH.test(key) ? "(hidden)" : asText(value),
          source,
        }),
      ),
    );
}

/** A saved tool result as the text the model would have read. */
export function renderOriginal(value: ControlValue | undefined): string | undefined {
  const result = isControlObject(value) ? value["result"] : undefined;
  if (!isControlObject(result)) return undefined;
  if (typeof result["text"] === "string") return result["text"];
  if (typeof result["stdout"] === "string") {
    // Command output is stored with line feeds escaped; paging by line needs real ones.
    const lines = `${result["stdout"]}${typeof result["stderr"] === "string" ? result["stderr"] : ""}`;
    return result["operation"] === "command" ? lines.replaceAll("\\u000a", "\n") : lines;
  }
  return asText(result["value"] ?? result);
}

/**
 * A read grant that covers the whole workspace root, so the repository may be shown. A relative
 * grant never does: it would be measured from the runtime's own folder, not from this workspace.
 */
export const readsWorkspace = (policy: ManagedFileUserPolicy, root: string): boolean =>
  policy.grants.some(
    (grant) =>
      grant.operations.includes("read") &&
      isAbsolute(grant.directory) &&
      inside(grant.directory, root),
  );

export function addressRunFor(input: {
  readonly services: AddressServices;
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly originals?: OriginalStore | undefined;
  readonly execution: ManagedFileExecution;
  readonly sessionKey: string;
  readonly child?: ChildWorkSnapshot | undefined;
  readonly profile: ProfileAdmissionSnapshot;
  readonly policy: ManagedFileUserPolicy;
  readonly root: string;
  readonly skills: readonly { readonly skillId: string; readonly instructions: string }[];
  readonly skillFiles?: SkillFiles | undefined;
  readonly ruleFiles: Promise<RuleFiles | undefined>;
  readonly attended?: boolean | undefined;
  /** Read when the run's instructions are described, after its tools exist. */
  readonly writeTool?: (() => boolean) | undefined;
  readonly consent?: AddressConsent | undefined;
  readonly workspaceIdentity?: string | null | undefined;
}): AddressRun {
  const { journal, scope, originals } = input;
  const effects = async () =>
    ((await journal.readSubmission(scope))?.effects ?? []).filter(
      (effect) => effect.outcome === "completed",
    );
  const saved = async (effect: JournalEffect | undefined) => {
    if (effect === undefined || originals === undefined) return undefined;
    const value = await originals.read(effect);
    if (value === undefined) return undefined;
    return (await originals.fullText(effect, value)) ?? renderOriginal(value);
  };
  return Object.freeze({
    sessionKey: input.sessionKey,
    sessionId: scope.identity.sessionId,
    // A subagent's inbox is keyed by the id its parent knows it by.
    runId: input.child?.child.execution.runId ?? input.execution.runId,
    ...(input.child ? { parentRunId: input.child.parent.execution.runId } : {}),
    profileId: input.execution.profileId,
    ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
    scope,
    profile: input.profile,
    configRevision: input.execution.configRevision,
    writes: input.services.writes,
    settingsWrites: input.services.settingsWrites,
    sessionSearch: { ...input.services.sessionSearch },
    workspaceRoot: input.root,
    workspaceReadable: readsWorkspace(input.policy, input.root),
    settings: Object.freeze([...profileSettings(input.profile), ...input.services.policySettings]),
    skills: Object.freeze(input.skills.map((s) => ({ id: s.skillId, text: s.instructions }))),
    ...(input.skillFiles ? { skillFiles: input.skillFiles } : {}),
    ...(input.writeTool === undefined
      ? {}
      : {
          get writeTool() {
            return input.writeTool?.() === true;
          },
        }),
    rules: () => input.ruleFiles,
    ...(input.attended === true ? { attended: true } : {}),
    ...(input.consent === undefined ? {} : { consent: input.consent }),
    outputs: {
      async list(): Promise<readonly AddressEntry[]> {
        return (await effects()).slice(-MAX_OUTPUTS).map((effect) => ({
          path: effect.effectId,
          detail: "saved result of a tool call in this run",
        }));
      },
      async read(callId: string): Promise<string | undefined> {
        return saved((await effects()).find((candidate) => candidate.effectId === callId));
      },
      async logs() {
        return (await effects())
          .map((effect, index) => ({ n: index + 1, callId: effect.effectId }))
          .slice(-MAX_OUTPUTS);
      },
      async log(n: number): Promise<string | undefined> {
        return saved((await effects())[n - 1]);
      },
    },
  });
}
