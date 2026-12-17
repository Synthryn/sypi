import type { ModelRole } from "../../../../../packages/protocol/src/model-controls.ts";
import type { RoleBinding } from "../../config/domains/model-roles.ts";
import type { ModelEntry, ModelsSource } from "../../runtime/models.ts";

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
          const refs = await source.refs(model);
          if (refs.ok && refs.credential === binding.credential && refs.model === binding.model)
            (marks[model.key] ??= []).push(name as ModelRole);
        }),
    ),
  );
  return marks;
}
