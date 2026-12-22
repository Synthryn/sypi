import type { ModelRole } from "../../../../../packages/protocol/src/model-controls.ts";
import type { RoleBinding } from "../../config/domains/model-roles.ts";
import type { ModelEntry, ModelsSource } from "../../runtime/models.ts";

type Binding = Pick<RoleBinding, "credential" | "model" | "label">;

/** Whether a model's runtime references are the ones `binding` keeps. */
export const refersTo = (
  refs:
    | { readonly ok: true; readonly credential: string; readonly model: string }
    | { readonly ok: false },
  binding: Binding,
): boolean => refs.ok && refs.credential === binding.credential && refs.model === binding.model;

/** The listed model `binding` names: only the models of that name are asked for their references. */
export async function boundModel(
  models: readonly ModelEntry[],
  binding: Binding,
  source: Pick<ModelsSource, "refs">,
): Promise<ModelEntry | undefined> {
  for (const model of models.filter((entry) => entry.name === binding.label)) {
    if (refersTo(await source.refs(model), binding)) return model;
  }
  return undefined;
}

/**
 * Roles bound to a model show on it: the binding keeps the runtime's references, so only the
 * models of that name are asked for theirs.
 */
export async function roleMarks(
  roles: Partial<Record<ModelRole, RoleBinding>>,
  models: readonly ModelEntry[],
  source: ModelsSource,
): Promise<Record<string, ModelRole[]>> {
  const marks: Record<string, ModelRole[]> = {};
  await Promise.all(
    Object.entries(roles).flatMap(([name, binding]) =>
      models
        .filter((model) => model.name === binding.label)
        .map(async (model) => {
          if (refersTo(await source.refs(model), binding))
            (marks[model.key] ??= []).push(name as ModelRole);
        }),
    ),
  );
  return marks;
}
