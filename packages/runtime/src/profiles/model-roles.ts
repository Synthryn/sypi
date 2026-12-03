import type { ChildModelRef, ChildRoleBinding } from "../../../protocol/src/child-work-contract.ts";
import { MODEL_ROLES, type ModelRole } from "../../../protocol/src/model-controls.ts";

export { MODEL_ROLES, type ModelRole };
/** A role's model by the runtime's references, and the reasoning effort the person pinned to it. */
export interface RoleModelRef extends ChildModelRef {
  readonly effort?: string;
}
/** Each role the person bound, by the runtime's credential and model references. */
export type ModelRoles = Readonly<Partial<Record<ModelRole, RoleModelRef>>>;

/** Revision a role binding carries until the person edits it (see `withDefaultChildRoles`). */
const DEFAULT_ROLE_REVISION = "default-1";

const reference = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0");

export function isModelRole(value: unknown): value is ModelRole {
  return (MODEL_ROLES as readonly unknown[]).includes(value);
}

/** Validates the roles the client sends with its policy; `undefined` means none are bound. */
export function resolveModelRoles(value: unknown): ModelRoles | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("invalid model roles");
  const roles: Partial<Record<ModelRole, RoleModelRef>> = {};
  for (const [id, step] of Object.entries(value)) {
    const refs = step as Record<string, unknown> | null;
    if (
      !isModelRole(id) ||
      refs === null ||
      typeof refs !== "object" ||
      Object.keys(refs).some(
        (key) => !["credentialReference", "modelReference", "effort"].includes(key),
      ) ||
      !reference(refs["credentialReference"]) ||
      !reference(refs["modelReference"]) ||
      (refs["effort"] !== undefined && !reference(refs["effort"]))
    )
      throw new TypeError("invalid model role");
    roles[id] = {
      credentialReference: refs["credentialReference"],
      modelReference: refs["modelReference"],
      ...(refs["effort"] === undefined ? {} : { effort: refs["effort"] }),
    };
  }
  return Object.freeze(roles);
}

/** The roles a profile's Context setting holds (JSON text); `undefined` when it is not valid roles. */
export function parseRoleSetting(text: string): ModelRoles | undefined {
  if (Buffer.byteLength(text) > 4096) return undefined;
  try {
    return resolveModelRoles(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** Helper roles with no model of their own keep the quick model that did their job before they existed. */
const FALLBACK_ROLE: Partial<Record<ModelRole, ModelRole>> = { memory: "fast", commit: "fast" };

/** The references `role` is bound to, else its fallback's; `undefined` when neither is bound. */
export function roleRef(roles: ModelRoles | undefined, role: ModelRole): RoleModelRef | undefined {
  for (let step: ModelRole | undefined = role; step !== undefined; step = FALLBACK_ROLE[step])
    if (roles?.[step]) return roles[step];
  return undefined;
}

/** The role whose binding answers for `role`: itself when bound and still offered, else its fallback's. */
function boundRole<
  P extends { readonly credentialReference: string; readonly modelReference: string },
>(roles: ModelRoles | undefined, providers: readonly P[], role: ModelRole) {
  for (let step: ModelRole | undefined = role; step !== undefined; step = FALLBACK_ROLE[step]) {
    const bound = roles?.[step];
    const provider =
      bound &&
      providers.find(
        (candidate) =>
          candidate.credentialReference === bound.credentialReference &&
          candidate.modelReference === bound.modelReference,
      );
    if (provider) return { provider, effort: bound.effort };
  }
  return undefined;
}

/**
 * The provider a role is bound to, or `undefined` when the role is unset or its account no longer
 * offers the model (callers then keep the profile's own binding).
 */
export function bindingForRole<
  P extends { readonly credentialReference: string; readonly modelReference: string },
>(roles: ModelRoles | undefined, providers: readonly P[], role: ModelRole): P | undefined {
  return boundRole(roles, providers, role)?.provider;
}

/**
 * The provider a request for `role` goes to: the role's own, else the profile's `own` binding. A
 * profile with no usable binding of its own (draft error, stale pin, no model) gets no role
 * route either, so a role never reaches an account the profile itself could not use.
 */
export function routeForRole<
  P extends { readonly credentialReference: string; readonly modelReference: string },
>(
  own: P | undefined,
  roles: ModelRoles,
  providers: readonly P[],
  role: ModelRole | undefined,
  /** Lays the role's pinned effort over its provider; the role's own model only. */
  withEffort: (provider: P, effort: string) => P = (provider) => provider,
): P | undefined {
  if (own === undefined || role === undefined) return own;
  const bound = boundRole(roles, providers, role);
  if (bound === undefined) return own;
  return bound.effort === undefined ? bound.provider : withEffort(bound.provider, bound.effort);
}

/** The references alone: what a child agent may be bound to never carries a reasoning effort. */
export const refsOf = ({ credentialReference, modelReference }: ChildModelRef): ChildModelRef => ({
  credentialReference,
  modelReference,
});

/** The model role a package's child role follows while it is unedited; every other child role follows `task`. */
export function followedRole(role: Pick<ChildRoleBinding, "packageId" | "roleId">): ModelRole {
  return role.packageId === "memory" && role.roleId === "reflect" ? "memory" : "task";
}

/**
 * A child role still on the model the profile suggested (never edited) follows the model role it
 * is tied to (`followedRole`); a role the person bound explicitly keeps its own model.
 */
export function withFollowedRole(role: ChildRoleBinding, model: ChildModelRef | undefined) {
  return model === undefined || role.revision !== DEFAULT_ROLE_REVISION || role.effort !== null
    ? role
    : { ...role, ...model };
}

/**
 * The role a turn runs on: a package's own, else the one asked for (plan), else vision for a prompt
 * with images. A prompt with images keeps the bound vision role over an asked one unless the asked
 * role's model is known to read images.
 */
export function turnRoleFor(input: {
  readonly submitted: ModelRole | undefined;
  readonly asked: ModelRole | undefined;
  readonly images: boolean;
  readonly visionBound: boolean;
  readonly askedReadsImages: () => boolean;
}): ModelRole | undefined {
  if (input.submitted !== undefined) return input.submitted;
  if (!input.images) return input.asked;
  const keepAsked =
    input.asked !== undefined &&
    (input.asked === "vision" || !input.visionBound || input.askedReadsImages());
  return keepAsked ? input.asked : "vision";
}
