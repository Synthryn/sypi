import type { ActionRegistry } from "../../actions/registry.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useEnhancedKeys } from "../environment/host.ts";
import { actionLabel } from "./model.ts";

/** `actionLabel` for this terminal: hints name a key it can send. */
export function useActionLabel(actions: ActionRegistry): (id: string) => string {
  const { config } = useEnvironment();
  const enhanced = useEnhancedKeys();
  return (id) => actionLabel(config, actions, id, enhanced);
}
