import { isAbsolute } from "node:path";
import { resultObject, text } from "./wire.ts";
import { mcpRevision } from "./mcp-wire.ts";

export interface RemoteSkillSettings {
  readonly projectIdentity: string;
  readonly profileId: string;
  readonly revision: number;
  readonly global: RemoteSkillSettingsLayer;
  readonly project: RemoteSkillSettingsLayer;
  readonly effective: {
    readonly selectedSkillIds: readonly string[];
    readonly enabledSkillIds: readonly string[];
    readonly disabledSkillIds: readonly string[];
    readonly selectionSource: {
      readonly kind: "cli" | "profile" | "project" | "global";
      readonly profileId?: string;
      readonly revision?: string;
    };
    readonly enablement: Readonly<
      Record<
        string,
        { readonly enabled: boolean; readonly source: "project" | "global" | "default" }
      >
    >;
  };
  readonly availableSkillIds: readonly string[];
  /** Enabled skills that were found but are not loaded, and why. */
  readonly refused: readonly { readonly id: string; readonly reason: string }[];
}
export interface RemoteSkillSettingsLayer {
  readonly selectedSkillIds?: readonly string[];
  readonly enabled?: Readonly<Record<string, boolean>>;
}
export interface RemoteSkillSettingsMutation {
  readonly status: "updated" | "unchanged" | "conflict";
  readonly revision: number;
  readonly scope: "global" | "project";
}

function skillId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Array.from(value).length <= 64 &&
    value === value.toLowerCase() &&
    /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(value)
  );
}
export function skillIds(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length > 256 ||
    value.some((id) => !skillId(id)) ||
    new Set(value).size !== value.length
  )
    throw new Error("private runtime returned invalid Skill IDs");
  return Object.freeze([...value]);
}
export function skillLayer(value: unknown, global = false): RemoteSkillSettingsLayer {
  const input = resultObject(value);
  if (
    Object.keys(input).some((key) => key !== "selectedSkillIds" && key !== "enabled") ||
    (global && (!Object.hasOwn(input, "selectedSkillIds") || !Object.hasOwn(input, "enabled")))
  )
    throw new Error("private runtime returned invalid Skill preferences");
  const enabled: Record<string, boolean> = Object.create(null);
  if (input["enabled"] !== undefined) {
    const entries = Object.entries(resultObject(input["enabled"]));
    if (entries.length > 256)
      throw new Error("private runtime returned too many Skill preferences");
    for (const [id, state] of entries) {
      if (!skillId(id) || typeof state !== "boolean")
        throw new Error("private runtime returned invalid Skill enablement");
      enabled[id] = state;
    }
  }
  return Object.freeze({
    ...(input["selectedSkillIds"] === undefined
      ? {}
      : { selectedSkillIds: skillIds(input["selectedSkillIds"]) }),
    ...(input["enabled"] === undefined ? {} : { enabled: Object.freeze(enabled) }),
  });
}
export function skillSettings(
  value: unknown,
  profileId: string,
  projectIdentity: string,
): RemoteSkillSettings {
  const input = resultObject(value);
  if (
    input["profileId"] !== profileId ||
    input["projectIdentity"] !== projectIdentity ||
    !isAbsolute(projectIdentity) ||
    !mcpRevision(input["revision"])
  )
    throw new Error("private runtime returned mismatched Skill settings");
  const effective = resultObject(input["effective"]);
  const selectedSkillIds = skillIds(effective["selectedSkillIds"]);
  const enabledSkillIds = skillIds(effective["enabledSkillIds"]);
  const disabledSkillIds = skillIds(effective["disabledSkillIds"]);
  const selection = resultObject(effective["selectionSource"]);
  const kind = selection["kind"];
  if (kind !== "cli" && kind !== "profile" && kind !== "project" && kind !== "global")
    throw new Error("private runtime returned invalid Skill selection source");
  if (kind === "profile" && (!text(selection["profileId"]) || !text(selection["revision"])))
    throw new Error("private runtime returned mismatched Skill selection source");
  const enablement: Record<
    string,
    { readonly enabled: boolean; readonly source: "project" | "global" | "default" }
  > = Object.create(null);
  const entries = Object.entries(resultObject(effective["enablement"]));
  if (entries.length > 1536) throw new Error("private runtime returned too many Skill states");
  for (const [id, raw] of entries) {
    const state = resultObject(raw),
      enabled = state["enabled"],
      source = state["source"];
    if (
      !skillId(id) ||
      typeof enabled !== "boolean" ||
      (source !== "project" && source !== "global" && source !== "default")
    )
      throw new Error("private runtime returned invalid Skill state");
    enablement[id] = Object.freeze({ enabled, source });
  }
  if (
    enabledSkillIds.some((id) => enablement[id]?.enabled !== true) ||
    disabledSkillIds.some((id) => enablement[id]?.enabled !== false) ||
    selectedSkillIds.some(
      (id) => !(enablement[id]?.enabled ? enabledSkillIds : disabledSkillIds).includes(id),
    ) ||
    [...enabledSkillIds, ...disabledSkillIds].some((id) => !selectedSkillIds.includes(id))
  )
    throw new Error("private runtime returned inconsistent Skill state");
  const skills = input["skills"],
    diagnostics = input["diagnostics"];
  if (
    !Array.isArray(skills) ||
    skills.length > 4096 ||
    !Array.isArray(diagnostics) ||
    diagnostics.length > 4128
  )
    throw new Error("private runtime returned invalid Skill metadata");
  const availableSkillIds = skillIds([
    ...new Set(skills.map((raw) => resultObject(resultObject(raw)["metadata"])["name"])),
  ]);
  const refused = new Map<string, string>();
  for (const raw of diagnostics) {
    const diagnostic = resultObject(raw);
    if (
      (diagnostic["skillId"] !== undefined && !skillId(diagnostic["skillId"])) ||
      ![
        "invalid-name",
        "input-limit",
        "unavailable-root",
        "missing-skill",
        "unsafe-path",
        "safe-open-unavailable",
        "missing-frontmatter",
        "frontmatter-limit",
        "invalid-metadata",
        "read-failed",
      ].includes(String(diagnostic["reason"]))
    )
      throw new Error("private runtime returned invalid Skill diagnostics");
    const id = diagnostic["skillId"],
      reason = String(diagnostic["reason"]),
      detail = diagnostic["detail"];
    // A skill held by one folder is "missing" from every other; neither says it is broken.
    if (
      typeof id === "string" &&
      !availableSkillIds.includes(id) &&
      reason !== "missing-skill" &&
      reason !== "unavailable-root"
    )
      refused.set(
        id,
        typeof detail === "string" ? detail.slice(0, 200) : reason.replaceAll("-", " "),
      );
  }
  return Object.freeze({
    projectIdentity,
    profileId,
    revision: input["revision"],
    global: skillLayer(input["global"], true),
    project: skillLayer(input["project"]),
    effective: Object.freeze({
      selectedSkillIds,
      enabledSkillIds,
      disabledSkillIds,
      selectionSource: Object.freeze(
        kind === "profile"
          ? {
              kind,
              profileId: String(selection["profileId"]),
              revision: String(selection["revision"]),
            }
          : { kind },
      ),
      enablement: Object.freeze(enablement),
    }),
    availableSkillIds,
    refused: Object.freeze([...refused].map(([id, reason]) => Object.freeze({ id, reason }))),
  });
}
export function skillMutation(
  value: unknown,
  scope: "global" | "project",
  expectedRevision: number,
): RemoteSkillSettingsMutation {
  const input = resultObject(value),
    status = input["status"],
    revision = input["revision"];
  if (
    input["scope"] !== scope ||
    !mcpRevision(revision) ||
    (status !== "updated" && status !== "unchanged" && status !== "conflict") ||
    (status === "updated" && revision !== expectedRevision + 1) ||
    (status === "unchanged" && revision !== expectedRevision)
  )
    throw new Error("private runtime returned invalid Skill mutation");
  return Object.freeze({ status, revision, scope });
}
