import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { Checkpoints } from "./checkpoints.ts";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root, VIEW } from "./declarations.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import {
  apply,
  lastRevertible,
  lastUndone,
  redoable,
  revertible,
  undoTargets,
  type Direction,
  type Outcome,
  type Target,
} from "./restore.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A restore that found changed files, kept until the user overwrites or keeps them. */
interface Waiting {
  readonly targets: readonly Target[];
  readonly direction: Direction;
  readonly conflicts: Outcome["conflicts"];
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The commands and the panel: what the user reads and presses. */
export class Consumer {
  private readonly revisions = new Map<string, string>();
  private readonly waiting = new Map<string, Waiting>();
  private readonly configs = new Map<string, Configuration>();
  private swept = false;

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly checkpoints: Checkpoints,
  ) {}

  /** The package settings admitted for the occurrence, read once per configuration revision. */
  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    this.configs.set(scope.configRevision, config);
    // Idle sessions past their age go the first time the settings are known.
    if (!this.swept) {
      this.swept = true;
      this.checkpoints.store.sweep(config.maxAgeDays * 86_400_000);
    }
    return config;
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

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const sessionId = scope.sessionId;
    const children = panelChildren({
      turns: this.checkpoints.turns(sessionId),
      store: this.checkpoints.store,
      config,
      notice,
      conflicts: this.waiting.get(sessionId)?.conflicts,
      insideGit: existsSync(join(this.checkpoints.workspace, ".git")),
      bytes: this.checkpoints.store.bytes(sessionId),
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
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
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: {
          kind: "text",
          text: (notice === "" ? IDLE : notice).slice(0, 1024),
        },
        root: { ...root, children } as never,
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Runs a restore; changed files hold it back until the user answers in the panel. */
  private run(
    sessionId: string,
    targets: readonly Target[],
    direction: Direction,
    config: Configuration,
    force: boolean,
  ): string {
    if (targets.length === 0) return direction === "undo" ? "Nothing to undo." : "Nothing to redo.";
    const outcome = apply(this.checkpoints, sessionId, targets, direction, config, force);
    if (outcome.conflicts.length > 0 && !force) {
      this.waiting.set(sessionId, { targets, direction, conflicts: outcome.conflicts });
      return `Nothing was written: ${plural(outcome.conflicts.length, "file")} not as the agent left ${outcome.conflicts.length === 1 ? "it" : "them"}.`;
    }
    this.waiting.delete(sessionId);
    const skipped = outcome.unavailable.map((item) => `${item.path} (${item.why})`);
    const verb = direction === "undo" ? "Restored" : "Redid";
    return [
      outcome.done.length === 0
        ? `${verb} nothing.`
        : `${verb} ${plural(outcome.done.length, "file")}: ${outcome.done.slice(0, 6).join(", ")}${outcome.done.length > 6 ? ", …" : ""}.`,
      ...(skipped.length > 0 ? [`Could not put back: ${skipped.slice(0, 4).join("; ")}.`] : []),
    ].join(" ");
  }

  private async show(occurrenceId: string, scope: PluginHostScope, notice: string) {
    const config = await this.settings(occurrenceId, scope);
    await this.publish(occurrenceId, scope, config, notice);
    return { status: notice === "" ? "shown" : notice.slice(0, 256) };
  }

  /** `/rewind` shows the panel; `/undo` and `/redo` act on the last turn, then show it. */
  async command(occurrenceId: string, scope: PluginHostScope, which: "rewind" | "undo" | "redo") {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    this.checkpoints.settle(scope.sessionId, config);
    this.waiting.delete(scope.sessionId);
    const turns = this.checkpoints.turns(scope.sessionId);
    let notice = "";
    if (which === "undo") {
      const turn = lastRevertible(turns);
      notice = turn
        ? `Turn #${turn.n}: ${this.run(
            scope.sessionId,
            revertible(turn).map((file) => ({ turn, file })),
            "undo",
            config,
            false,
          )}`
        : "Nothing to undo.";
    } else if (which === "redo")
      notice = this.run(scope.sessionId, lastUndone(turns), "redo", config, false);
    return this.show(occurrenceId, scope, notice);
  }

  private find(sessionId: string, n: number) {
    return this.checkpoints.turns(sessionId).find((turn) => turn.n === n);
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const sessionId = scope.sessionId;
    this.checkpoints.settle(sessionId, config);
    const turns = this.checkpoints.turns(sessionId);
    const waiting = this.waiting.get(sessionId);
    let notice = "That action is no longer available.";
    const [kind = "", first = "", second = ""] = nodeId.split(":");
    const turn = this.find(sessionId, Number(first));
    if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (kind === "force" && waiting)
      notice = this.run(sessionId, waiting.targets, waiting.direction, config, true);
    else if (kind === "refresh") notice = "";
    else if (kind === "cancel") {
      this.waiting.delete(sessionId);
      notice = "Kept your files as they are.";
    } else if (turn) {
      this.waiting.delete(sessionId);
      const file = turn.files[Number(second)];
      if (kind === "u")
        notice = this.run(
          sessionId,
          revertible(turn).map((f) => ({ turn, file: f })),
          "undo",
          config,
          false,
        );
      else if (kind === "r")
        notice = this.run(
          sessionId,
          redoable(turn).map((f) => ({ turn, file: f })),
          "redo",
          config,
          false,
        );
      else if (kind === "w")
        notice = this.run(
          sessionId,
          undoTargets(turns.slice(turns.indexOf(turn))),
          "undo",
          config,
          false,
        );
      else if (file && kind === "uf" && !file.undone)
        notice = this.run(sessionId, [{ turn, file }], "undo", config, false);
      else if (file && kind === "rf" && file.undone)
        notice = this.run(sessionId, [{ turn, file }], "redo", config, false);
    }
    await this.publish(occurrenceId, scope, config, notice);
    return { status: notice.slice(0, 256) };
  }
}
