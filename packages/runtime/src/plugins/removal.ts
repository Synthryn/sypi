import { chmodSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostInstance } from "../../../protocol/src/plugin-host-contract.ts";
import type { PluginGenerationRegistry } from "./generations.ts";
import {
  stagedPackageKey,
  type InstallReceiptStore,
  type ReviewedArtifact,
  type RemovalResources,
} from "./install-receipts.ts";
import type { ProcessPluginHost } from "./process-host.ts";

export interface PluginRemovalResult {
  readonly status: "removed" | "removal-incomplete";
  readonly remaining: readonly string[];
}
export interface PluginRemovalTarget {
  readonly instance: PluginHostInstance;
  readonly host: ProcessPluginHost;
}

function writable(path: string): void {
  chmodSync(path, 0o700);
  for (const entry of readdirSync(path, { withFileTypes: true }))
    if (entry.isDirectory()) writable(join(path, entry.name));
}

/** Runtime-only user operation. Never removes session, draft, history or plugin state files. */
export class PluginRemovalController {
  private readonly targets = new Map<string, PluginRemovalTarget>();
  private readonly store: InstallReceiptStore;
  private readonly generations: PluginGenerationRegistry;
  constructor(store: InstallReceiptStore, generations: PluginGenerationRegistry) {
    this.store = store;
    this.generations = generations;
  }
  bind(target: PluginRemovalTarget): void {
    if (this.targets.has(target.instance.instanceId))
      throw new Error("removal target already bound");
    this.targets.set(target.instance.instanceId, {
      host: target.host,
      instance: structuredClone(target.instance),
    });
  }
  unbind(instanceId: string): void {
    this.targets.delete(instanceId);
  }
  /** Fences every retained instance of these bytes before returning the cleanup promise.
   * A fresh explicit approval is required to enable again; captured drafts cannot authorize it.
   */
  remove(input: {
    readonly review: ReviewedArtifact;
    readonly mode: "drain" | "cancel";
    readonly uninstall: boolean;
  }): Promise<PluginRemovalResult> {
    const review = structuredClone(input.review);
    let withdrawal: RemovalResources;
    try {
      withdrawal = this.store.beginRemoval(review);
    } catch (error) {
      return Promise.resolve({
        status: "removal-incomplete",
        remaining: [`installation withdrawal: ${String(error)}`],
      });
    }
    const targets = [...this.targets.values()].filter(
      ({ instance }) =>
        instance.package.digest === review.sha256 &&
        instance.package.origin === review.manifest.identity.origin &&
        instance.package.id === review.manifest.identity.id,
    );
    for (const { host } of targets) host.fence();
    this.generations.withdrawPackage(review.sha256);
    const stops = targets.map(({ host }) =>
      host.shutdown(input.mode === "drain" ? "drained" : "failed"),
    );
    return (async () => {
      try {
        const remaining: string[] = [...(await withdrawal.settle())];
        const results = await Promise.allSettled(stops);
        for (const [index, result] of results.entries()) {
          const target = targets[index];
          if (!target) throw new Error("missing removal target");
          if (result.status === "rejected")
            remaining.push(`${target.instance.instanceId}: ${String(result.reason)}`);
          else if (!["complete", "not_started"].includes(result.value.cleanup.status))
            remaining.push(
              `${target.instance.instanceId}: process cleanup ${result.value.cleanup.status}`,
            );
          const pending = target.host.removalStatus().pendingEffects;
          if (pending)
            remaining.push(`${target.instance.instanceId}: ${pending} effect resources unsettled`);
        }
        remaining.push(...this.generations.retirePackage(review.sha256));
        if (this.store.hasInstallationReference(review)) remaining.push("installation reference");
        if (input.uninstall && !remaining.length) {
          try {
            const directory = join(this.store.stagingDirectory, stagedPackageKey(review));
            try {
              writable(directory);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            }
            rmSync(directory, { recursive: true, force: true });
          } catch (error) {
            remaining.push(`staged bytes: ${String(error)}`);
          }
        }
        return { status: remaining.length ? "removal-incomplete" : "removed", remaining };
      } finally {
        withdrawal.release();
      }
    })();
  }
}
