import { isAbsolute } from "node:path";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  objectSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { isRecord } from "../files.ts";

const ui = (group: string, label: string) => ({ tab: "Agents", group, label });

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

/** A model the user approved for agents to choose when they delegate. */
export interface AllowedModel {
  readonly credential: string;
  readonly model: string;
  readonly efforts: readonly Effort[];
}

export const subagentsRolesDirs = sensitive(
  objectSetting<readonly string[]>({
    id: "subagents.rolesDirs",
    default: [],
    description:
      "More folders of agent role files (*.md with a --- header: name, label, tools, model; the text after it is the role's instructions), by absolute path. Read after the project's .sypi/agents; a role there with the same name wins. A role file never adds a tool or a model beyond what the profile's roles and subagents.allowedModels give. At most 16.",
    ui: ui("Roles", "Role folders"),
    parse: (value) =>
      Array.isArray(value) &&
      value.length <= 16 &&
      value.every((path) => typeof path === "string" && path.length <= 4096 && isAbsolute(path))
        ? { value: [...(value as string[])] }
        : { error: "must be a list of at most 16 absolute folder paths" },
  }),
);

export const subagentsAllowedModels = sensitive(
  objectSetting<readonly AllowedModel[]>({
    id: "subagents.allowedModels",
    default: [],
    description:
      'Models an agent may pick when it delegates, by credential and model reference, each with the efforts it may ask for, e.g. [{ credential = "work", model = "small", efforts = ["low"] }]. Empty means agents never choose a model. A choice above subagents.maxEffort is refused.',
    ui: ui("Models", "Approved models"),
    parse(value) {
      if (!Array.isArray(value) || value.length > 32)
        return { error: "must be a list of at most 32 models" };
      const models: AllowedModel[] = [];
      for (const entry of value) {
        const credential = isRecord(entry) ? entry["credential"] : undefined;
        const model = isRecord(entry) ? entry["model"] : undefined;
        const efforts = isRecord(entry) ? (entry["efforts"] ?? []) : undefined;
        if (
          typeof credential !== "string" ||
          credential === "" ||
          typeof model !== "string" ||
          model === "" ||
          !Array.isArray(efforts) ||
          !efforts.every((effort) => (EFFORTS as readonly unknown[]).includes(effort))
        )
          return { error: "each model needs a credential, a model and optionally efforts" };
        models.push({ credential, model, efforts: efforts as Effort[] });
      }
      return { value: models };
    },
  }),
);

export const subagentsMaxEffort = sensitive(
  choiceSetting({
    id: "subagents.maxEffort",
    default: "high",
    options: EFFORTS,
    description:
      "Highest reasoning effort an agent may ask for when it delegates to one of the approved models; a higher request is refused.",
    ui: ui("Models", "Highest effort per spawn"),
  }),
);

export const subagentsIsolatedCommands = sensitive(
  choiceSetting({
    id: "subagents.isolatedCommands",
    default: "deny",
    options: ["deny", "ask"] as const,
    description:
      "ask: an isolated agent may run commands in its own copy of the repository; each command asks you first, the card says it runs in the agent's copy, and no remembered approval covers it. deny: isolated agents run no commands.",
    ui: ui("Isolation", "Commands in isolated copies"),
  }),
);

export const subagentsIsolationBackend = sensitive(
  choiceSetting({
    id: "subagents.isolationBackend",
    default: "git-worktree",
    options: ["git-worktree", "copy-on-write"] as const,
    description:
      "How an isolated agent's copy is made. git-worktree: a git worktree and branch. copy-on-write: a copy-on-write checkout made by the ovnfs tool, which also works outside git and opens without copying; it must be installed (SyPi never installs it) and is recommended when it is found on your PATH.",
    ui: ui("Isolation", "Copy method"),
  }),
);

export const subagentsOvnfsPath = sensitive(
  textSetting({
    id: "ovnfs.path",
    default: "",
    empty: true,
    description:
      "The ovnfs executable used when subagents.isolationBackend is copy-on-write. Empty looks for ovnfs on your PATH. A path that is not an executable file makes copy-on-write unavailable (no other ovnfs is tried).",
    ui: ui("Isolation", "ovnfs executable"),
  }),
);

export const subagentsMaxBackground = intSetting({
  id: "subagents.maxBackground",
  default: 3,
  min: 0,
  max: 16,
  description:
    "Agents the model may start in the background at once (it carries on while they work and their results arrive as messages). 0 turns background agents off.",
  ui: ui("Pool", "Background agents"),
});

export const subagentsMaxDetached = intSetting({
  id: "subagents.maxDetached",
  default: 0,
  min: 0,
  max: 16,
  description:
    "Agents the model may start detached at once: they keep working after the turn that started them ends, until the session stops or you stop them, and their result arrives later as a message. Revived agents count too (revive always allows one). 0 turns detached agents off.",
  ui: ui("Pool", "Detached agents"),
});

export const subagentsRevive = boolSetting({
  id: "subagents.revive",
  default: true,
  description:
    "Let a finished or stopped agent be revived from its saved transcript with the Revive button or the model's agent-revive and agent-message tools (the tools go through your usual tool approval). A revived agent keeps its own role, model and permissions and never gains more. Never happens by itself after a crash.",
  ui: ui("Pool", "Revive agents"),
});

export const subagentsDirectorMode = boolSetting({
  id: "subagents.directorMode",
  default: false,
  description:
    "The model coordinates several detached agents instead of doing the work itself: it assigns tasks, messages workers and collects their results. Adds that instruction to the delegate tool; needs subagents.maxDetached above 0.",
  ui: ui("Pool", "Director mode"),
});

export const subagentsStructured = boolSetting({
  id: "subagents.structured",
  default: true,
  description:
    "Let the model ask an agent for a structured answer (an output schema). The answer is checked and the agent gets one retry. Off ignores the schema.",
  ui: ui("Pool", "Structured answers"),
});

export const subagentsDelegation = choiceSetting({
  id: "subagents.delegation",
  default: "balanced",
  options: ["low", "balanced", "high"] as const,
  description:
    "How readily the model hands work to agents: low only for large separate work, balanced adds no guidance, high for every separable piece.",
  ui: ui("Pool", "Delegation"),
});

export const subagentsAutoApprove = boolSetting({
  id: "subagents.autoApprove",
  default: false,
  description:
    "Skip the approval prompt when the model delegates, messages, revives or collects agents (delegate-tool, agent-message, agent-revive, agent-collect). Each helper is model-billed. Applying a helper's changes (delegate-apply) and anything that asks on every call still ask. Agents' own file, command and MCP approvals still ask. Read on each request, so turning it off prompts again at once; an \"allow for the session\" answer already given lasts until that session ends.",
  ui: ui("Pool", "Skip approval for delegation"),
});

export const SUBAGENT_DELEGATION_SETTINGS = [
  subagentsRolesDirs,
  subagentsAllowedModels,
  subagentsMaxEffort,
  subagentsIsolatedCommands,
  subagentsIsolationBackend,
  subagentsOvnfsPath,
  subagentsMaxBackground,
  subagentsMaxDetached,
  subagentsRevive,
  subagentsDirectorMode,
  subagentsStructured,
  subagentsDelegation,
  subagentsAutoApprove,
] as const;

export interface DelegationConfig {
  readonly rolesDirs: readonly string[];
  readonly allowedModels: readonly AllowedModel[];
  readonly maxEffort: Effort;
  readonly isolatedCommands: "deny" | "ask";
  readonly isolationBackend: "git-worktree" | "copy-on-write";
  readonly ovnfsPath: string;
  readonly maxBackground: number;
  readonly maxDetached: number;
  readonly revive: boolean;
  readonly directorMode: boolean;
  readonly structured: boolean;
  readonly delegation: "low" | "balanced" | "high";
  readonly autoApprove: boolean;
}

export function delegationConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): DelegationConfig {
  return {
    rolesDirs: get(subagentsRolesDirs),
    allowedModels: get(subagentsAllowedModels),
    maxEffort: get(subagentsMaxEffort),
    isolatedCommands: get(subagentsIsolatedCommands),
    isolationBackend: get(subagentsIsolationBackend),
    ovnfsPath: get(subagentsOvnfsPath),
    maxBackground: get(subagentsMaxBackground),
    maxDetached: get(subagentsMaxDetached),
    revive: get(subagentsRevive),
    directorMode: get(subagentsDirectorMode),
    structured: get(subagentsStructured),
    delegation: get(subagentsDelegation),
    autoApprove: get(subagentsAutoApprove),
  };
}
