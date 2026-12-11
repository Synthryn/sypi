import {
  MODEL_ROLES,
  type ModelRole,
} from "../../../../../packages/protocol/src/model-controls.ts";
import { isRecord } from "../files.ts";
import {
  boolSetting,
  objectSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";

/** A model and account bound to one role, by the runtime's references; `label` is only for display. */
export interface RoleBinding {
  readonly credential: string;
  readonly model: string;
  readonly label: string;
  /** The reasoning effort pinned to the role; empty leaves the model's own. */
  readonly effort: string;
}

/** What a role that is not bound holds. */
export const UNBOUND: RoleBinding = { credential: "", model: "", label: "", effort: "" };

const WHAT: Record<ModelRole, { label: string; says: string }> = {
  fast: {
    label: "Fast",
    says: "quick jobs: side questions, session titles, auto-effort judging and prompt suggestions; also memory and commit work until they have a model of their own",
  },
  slow: { label: "Deep", says: "hard tasks" },
  plan: { label: "Plan", says: "plans" },
  vision: { label: "Vision", says: "images" },
  task: { label: "Subagents", says: "subagents" },
  memory: { label: "Memory", says: "memory reflection" },
  commit: { label: "Commit", says: "commit messages and commit splitting" },
};
export const ROLE_LABEL: Readonly<Record<ModelRole, string>> = Object.fromEntries(
  MODEL_ROLES.map((role) => [role, WHAT[role].label]),
) as Record<ModelRole, string>;

const role = (id: ModelRole): SettingDefinition<RoleBinding> =>
  sensitive(
    objectSetting<RoleBinding>({
      id: `modelRoles.${id}`,
      default: UNBOUND,
      description: `Model for ${WHAT[id].says}. Enter chooses one; an effort in the file pins its reasoning level.`,
      ui: { tab: "Agents", group: "Roles", label: WHAT[id].label },
      parse(value) {
        if (!isRecord(value) || Object.keys(value).some((key) => !(key in UNBOUND))) {
          return { error: "must be a table of credential, model, label and effort" };
        }
        const { credential = "", model = "", label = "", effort = "" } = value;
        if (
          typeof credential !== "string" ||
          typeof model !== "string" ||
          typeof label !== "string" ||
          typeof effort !== "string"
        )
          return { error: "credential, model, label and effort must be text" };
        if ((credential === "") !== (model === ""))
          return { error: "credential and model are set together or not at all" };
        if (!/^[A-Za-z0-9_.-]{0,32}$/u.test(effort))
          return { error: "effort must be a short word such as high" };
        return { value: { credential, model, label, effort } };
      },
    }),
  );

export const modelRoleSettings = Object.fromEntries(
  MODEL_ROLES.map((id) => [id, role(id)]),
) as Record<ModelRole, SettingDefinition<RoleBinding>>;

export const effortFormat = textSetting({
  id: "effort.format",
  default: "{model} ({effort})",
  empty: true,
  description:
    "The status line's model segment while a reasoning effort is set; {model} and {effort} are replaced. Empty shows the model alone.",
  ui: { tab: "Labels", group: "Reasoning effort", label: "Model segment" },
});

const rolesText = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `modelRoles.${key}`,
    default: value,
    description,
    ui: { tab: "Labels", group: "Roles", label },
  });
export const pickerTitle = rolesText(
  "pickerTitle",
  "Model for {role}",
  "Picker title",
  "Heading of the model picker while it chooses a role's model; {role} is replaced.",
);
export const unbound = rolesText(
  "unbound",
  "Same as default",
  "Unbound role",
  "Shown for a role that has no model of its own.",
);

const localRoles = sensitive(
  objectSetting<readonly ModelRole[]>({
    id: "modelRoles.localRoles",
    default: [],
    description:
      "Roles that stay on a local OpenAI-compatible server (Ollama, LM Studio, llama.cpp) bound to them as a Custom endpoint account. Such a role never uses the profile's own model or the shared fallback chain: when its server is down the job is skipped with one notice, unless a fallback chain for that role is set in models.fallbackChains. Use fast for titles, auto-effort judging and prompt suggestions, memory for reflection.",
    ui: { tab: "Agents", group: "Roles", label: "Local-only roles" },
    parse(value) {
      if (
        !Array.isArray(value) ||
        value.some((r) => !(MODEL_ROLES as readonly unknown[]).includes(r))
      )
        return { error: `must be a list of roles (${MODEL_ROLES.join(", ")})` };
      return { value: [...new Set(value as ModelRole[])] };
    },
  }),
);
const allowRemoteLocal = sensitive(
  boolSetting({
    id: "modelRoles.allowRemoteLocal",
    default: false,
    description:
      "Let a local-only role use a Custom endpoint that is not on this machine (a confirmed https host). Off keeps local-only roles on loopback addresses.",
    ui: { tab: "Agents", group: "Roles", label: "Local roles may leave this machine" },
  }),
);
export const MODEL_ROLE_SETTINGS = [
  ...Object.values(modelRoleSettings),
  localRoles,
  allowRemoteLocal,
  pickerTitle,
  unbound,
  effortFormat,
] as const;

export interface ModelRolesConfig {
  /** Each role the person bound; a role left out uses the profile's own model. */
  readonly roles: Readonly<Partial<Record<ModelRole, RoleBinding>>>;
  readonly pickerTitle: string;
  readonly unbound: string;
  readonly effortFormat: string;
  /** Roles kept on a local server: never the profile's model nor the shared chain. */
  readonly localRoles: readonly ModelRole[];
  /** Whether a local-only role may use a non-loopback Custom endpoint. */
  readonly allowRemoteLocal: boolean;
}

export function modelRolesConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelRolesConfig {
  const roles: Partial<Record<ModelRole, RoleBinding>> = {};
  for (const id of MODEL_ROLES) {
    const bound = get(modelRoleSettings[id]);
    if (bound.credential !== "") roles[id] = bound;
  }
  return {
    roles,
    pickerTitle: get(pickerTitle),
    unbound: get(unbound),
    effortFormat: get(effortFormat),
    localRoles: get(localRoles),
    allowRemoteLocal: get(allowRemoteLocal),
  };
}
