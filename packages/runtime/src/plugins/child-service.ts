import { isChildWorkEffect } from "../../../protocol/src/child-work-contract.ts";
import type {
  PluginHostEffectSpec,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { RuntimeChildWork } from "../sessions/child-work.ts";
import { EffectRefusal, type EffectBackend, type EffectBackendContext } from "./effects.ts";

/** Child effects retain the admitted run and contribution, never a package-supplied owner. */
export class PluginChildBackend implements EffectBackend {
  readonly capMs = 120000;
  private owner: RuntimeChildWork | undefined;
  bind(owner: RuntimeChildWork): void {
    if (this.owner) throw new Error("child owner is already bound");
    this.owner = owner;
  }
  async prepare(effect: PluginHostEffectSpec, context: EffectBackendContext) {
    const { occurrence } = context;
    const owner = this.owner;
    if (!owner || !isChildWorkEffect(effect)) throw new EffectRefusal("unavailable");
    if (
      occurrence.purpose !== "invocation" ||
      occurrence.runId !== effect.parentRunId ||
      !occurrence.operationId ||
      !occurrence.contributionId
    )
      throw new EffectRefusal("stale-scope");
    const caller = {
      origin: occurrence.instance.package.origin,
      packageId: occurrence.instance.package.id,
      contributionId: occurrence.contributionId,
    };
    return {
      dispatch: async (): Promise<PluginHostJson> => {
        context.assertCurrent();
        let value: unknown;
        switch (effect.kind) {
          case "child.roles":
            value = owner.roles(effect.parentRunId, caller);
            break;
          case "child.start":
            value = await owner.start(effect, caller, () => context.assertCurrent());
            break;
          case "child.status":
            value = await owner.snapshot(effect.parentRunId, effect.childRunId, caller);
            break;
          case "child.await":
            value = await owner.awaitChild(
              effect.parentRunId,
              effect.childRunId,
              caller,
              context.signal,
            );
            break;
          case "child.cancel":
            value = await owner.cancel(effect, caller);
            break;
          case "child.handoff":
            value = await owner.handoff(effect, caller, () => context.assertCurrent());
            break;
        }
        return value as PluginHostJson;
      },
      release() {},
    };
  }
}
