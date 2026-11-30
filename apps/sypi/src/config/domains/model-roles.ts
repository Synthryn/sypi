import {
  MODEL_ROLES,
  type ModelRole,
} from "../../../../../packages/protocol/src/model-controls.ts";
import { objectSetting, textSetting, type SettingDefinition, sensitive } from "../registry.ts";

/** A model and account bound to one role, by the runtime's references; `label` is only for display. */
export interface RoleBinding {
  readonly credential: string;
  readonly model: string;
  readonly label: string;
}

/** What a role that is not bound holds. */
export const UNBOUND: RoleBinding = { credential: "", model: "", label: "" };

const WHAT: Record<ModelRole, { label: string; says: string }> = {
  fast: {
    label: "Fast",
    says: "quick jobs: side questions, commit messages",
  },
  slow: { label: "Deep", says: "hard tasks" },
  plan: { label: "Plan", says: "plans" },
  vision: { label: "Vision", says: "images" },
  task: { label: "Agents", says: "sub-agents" },
};
export const ROLE_LABEL: Readonly<Record<ModelRole, string>> = Object.fromEntries(
  MODEL_ROLES.map((role) => [role, WHAT[role].label]),
) as Record<ModelRole, string>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const role = (id: ModelRole): SettingDefinition<RoleBinding> =>
  sensitive(
    objectSetting<RoleBinding>({
      id: `modelRoles.${id}`,
      default: UNBOUND,
      description: `Model for ${WHAT[id].says}. Enter chooses one.`,
      ui: { tab: "Models", group: "Roles", label: WHAT[id].label },
      parse(value) {
        if (!isRecord(value) || Object.keys(value).some((key) => !(key in UNBOUND))) {
          return { error: "must be a table of credential, model and label" };
        }
        const { credential = "", model = "", label = "" } = value;
        if (
          typeof credential !== "string" ||
          typeof model !== "string" ||
          typeof label !== "string"
        )
          return { error: "credential, model and label must be text" };
        if ((credential === "") !== (model === ""))
          return { error: "credential and model are set together or not at all" };
        return { value: { credential, model, label } };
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
  ui: { tab: "Models", group: "Reasoning effort", label: "Model segment" },
});

const rolesText = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `modelRoles.${key}`,
    default: value,
    description,
    ui: { tab: "Models", group: "Roles", label },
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

export const MODEL_ROLE_SETTINGS = [
  ...Object.values(modelRoleSettings),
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
  };
}
