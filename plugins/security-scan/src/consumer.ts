import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import {
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_LIST_CONTRIBUTION_ID,
  addressRequest,
} from "@synthryn/sypi/sdk/addresses";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root } from "./declarations.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import { AddressError, listAddress, readAddress } from "./address.ts";
import { ScanStore } from "./store.ts";
import { validate, validationLine } from "./validate.ts";
import { card, CATEGORIES, run, type Category, type Input } from "./report.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal before any scanning. */
export class Refusal extends Error {}

interface Context {
  viewRevision: string;
}

/** A tool call's arguments checked against what its schema allows. */
export function checkedInput(input: PluginHostJson): Input {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  const { path, categories, ...rest } = input as Record<string, PluginHostJson>;
  if (Object.keys(rest).length > 0) throw new Refusal("Invalid input");
  if (path !== undefined) {
    if (
      typeof path !== "string" ||
      path === "" ||
      path.length > 512 ||
      path.startsWith("/") ||
      path.split("/").includes("..")
    )
      throw new Refusal("path must be a workspace-relative folder or file without '..'");
  }
  if (categories !== undefined) {
    if (
      !Array.isArray(categories) ||
      categories.length === 0 ||
      categories.some((c) => !CATEGORIES.includes(c as Category))
    )
      throw new Refusal(`categories must be a non-empty list of ${CATEGORIES.join(", ")}`);
  }
  return {
    ...(path === undefined ? {} : { path }),
    ...(categories === undefined ? {} : { categories: categories as Category[] }),
  };
}

export class SecurityConsumer {
  private readonly contexts = new Map<string, Context>();
  private readonly store: ScanStore;

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    stateDirectory: string,
  ) {
    this.store = new ScanStore(join(stateDirectory, "scans"));
  }

  private async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    return configuration(captured.configuration);
  }

  private context(scope: PluginHostScope): Context {
    const key = JSON.stringify([scope.operationId, scope.runId]);
    let context = this.contexts.get(key);
    if (!context) {
      context = { viewRevision: this.view.revision };
      this.contexts.set(key, context);
    }
    return context;
  }

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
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

  /** With `validateOnScan`, rechecks the newest stored scan before a newer one replaces it as latest. */
  private revalidate(config: Configuration): string {
    const last = config.validateOnScan ? this.store.read("latest") : undefined;
    return last ? validationLine(validate(this.store, last, this.workspace, config)) : "";
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const context = this.context(scope);
    let children;
    let fallback = IDLE;
    try {
      const report = run(this.workspace, {}, config);
      const rechecked = this.revalidate(config);
      this.store.save(report, {}, config);
      children = panelChildren(report, notice, rechecked);
      fallback = `Security scan: ${report.findings.length} findings.`;
    } catch (error) {
      fallback = `Scan failed: ${String(error instanceof Error ? error.message : error)}`;
      children = [{ kind: "text" as const, nodeId: "failed", text: fallback.slice(0, 512) }];
    }
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: "security",
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: fallback },
        root: { ...root, children },
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: context.viewRevision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    context.viewRevision = revision;
  }

  /** `security.scan`: the findings as the typed result the client draws as a card; `address`: the stored scans. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (tool === ADDRESS_CONTRIBUTION_ID) {
      try {
        return { text: readAddress(addressRequest(input), this.store) };
      } catch (error) {
        if (error instanceof AddressError) throw new Refusal(error.message);
        throw error;
      }
    }
    if (tool === ADDRESS_LIST_CONTRIBUTION_ID) return listAddress(this.store);
    if (tool === "security.validate") {
      const id = (input as { scan?: unknown } | null)?.scan ?? "latest";
      if (typeof id !== "string") throw new Refusal("scan must be a scan id or latest");
      const scan = this.store.read(id);
      if (!scan) throw new Refusal(`No stored scan ${id}; run security.scan first.`);
      const config = await this.settings(occurrenceId, scope);
      const done = validate(this.store, scan, this.workspace, config);
      const counts = (done.validation as NonNullable<typeof done.validation>).counts;
      return {
        scan: done.id,
        checked: done.findings.length,
        stillPresent: counts["still-present"],
        moved: counts.moved,
        fixed: counts.fixed,
        fileGone: counts["file-gone"],
        unchecked: counts.unchecked ?? 0,
        text: validationLine(done),
      };
    }
    if (tool !== "security.scan") throw new Refusal("Unknown tool");
    const args = checkedInput(input);
    const config = await this.settings(occurrenceId, scope);
    const report = run(this.workspace, args, config, signal);
    this.revalidate(config);
    this.store.save(report, args, config);
    return card(report) as PluginHostJson;
  }

  /** `/security`: scans and shows the panel. */
  async command(occurrenceId: string, scope: PluginHostScope) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    await this.publish(occurrenceId, scope, await this.settings(occurrenceId, scope), "");
    return { status: "shown" };
  }

  /** Panel actions: scan again. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    if (params.scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const { occurrenceId, nodeId, value, scope } = params;
    const config = await this.settings(occurrenceId, scope);
    const again = value.kind === "press" && nodeId === "rescan";
    const notice = again ? "Scanned again." : "Not changed: that action is not supported.";
    await this.publish(occurrenceId, scope, config, notice);
    return { status: notice };
  }
}
