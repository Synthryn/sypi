import type {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  InteractionError,
  InteractionResult,
} from "@sytui/core";
import { artifactError, type InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";

export interface InputInteractionRegistries {
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
}

export function applyArtifactRegistries(
  registries: InputInteractionRegistries,
  artifacts: InputInteractionArtifactSnapshot,
): InteractionResult<boolean> {
  try {
    const commands = registries.commands.replace(artifacts.bindings);
    if (!commands.ok) return commands;
    const targets = registries.dispatcher.replaceTargets(artifacts.targets);
    if (!targets.ok) return targets;
    const scopes = registries.focus.replaceScopes(artifacts.focusScopes);
    if (!scopes.ok) return scopes;
    for (const scope of artifacts.focusScopes) {
      if (scope.modal !== true || registries.focus.state.modalScopeIds.includes(scope.id)) continue;
      const pushed = registries.focus.pushModal(scope.id, scope.invokerId);
      if (!pushed.ok) return pushed;
    }
    const hits = registries.hitTester.replace(artifacts.hitRegions);
    if (!hits.ok) return hits;
    return success(true);
  } catch (cause: unknown) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.replace",
        ["registries that accept the complete artifact snapshot"],
        [cause instanceof Error ? "registry threw an Error" : "registry threw an unknown value"],
        "repair the interaction artifact boundary before publishing again",
      ),
    );
  }
}

export function failClosed(
  registries: InputInteractionRegistries,
  rootScopeId: string,
): InteractionResult<boolean> {
  try {
    const commands = registries.commands.replace([]);
    if (!commands.ok) return commands;
    const targets = registries.dispatcher.replaceTargets([]);
    if (!targets.ok) return targets;
    const scopes = registries.focus.replaceScopes([{ id: rootScopeId, nodeIds: [] }]);
    if (!scopes.ok) return scopes;
    const hits = registries.hitTester.replace([]);
    if (!hits.ok) return hits;
    return success(true);
  } catch (cause: unknown) {
    return failure(
      artifactError(
        "interaction-target-invalid",
        "interaction.artifacts.fail-closed",
        ["registries that can be cleared safely"],
        [cause instanceof Error ? "registry threw an Error" : "registry threw an unknown value"],
        "recreate the interaction host before accepting input",
      ),
    );
  }
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
