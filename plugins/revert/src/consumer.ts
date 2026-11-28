import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { digest, parseRevert, placeOf, readPlain } from "./revert.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** `/revert-hunk <json>`: undoes one change in a workspace file once the person approves the write. */
export class RevertConsumer {
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly workspace: string,
  ) {}

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs: number) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  /**
   * The file must hold the change exactly once as it was made, and be what this read; the host then
   * shows the change as a diff and writes only when approved. Every refusal names the file, so the
   * client can tell which change it was for.
   */
  async command(occurrenceId: string, scope: PluginHostScope, text: string, remainingMs: number) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const revert = parseRevert(text);
    const { path, text: current } = readPlain(this.workspace, revert.path);
    const { oldText, newText } = placeOf(revert.path, current, revert);
    try {
      await this.effect(
        occurrenceId,
        { kind: "workspace.write", path, expectedDigest: digest(current), oldText, newText },
        remainingMs,
      );
    } catch (error) {
      throw new Error(`${revert.path}: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    return { status: `Reverted a change in ${revert.path}.` };
  }
}
