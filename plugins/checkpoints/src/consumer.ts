import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import {
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostMethodMap,
  type PluginHostScope,
  plural,
} from "@synthryn/sypi/sdk/host";
import type { Checkpoints } from "./checkpoints.ts";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, NOTICE, root, STATUS, VIEW } from "./declarations.ts";
import { cardText, interactionsOf, panelChildren, turnCounts } from "./panel.ts";
import type { Turn } from "./store.ts";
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

export interface Registrations {
  readonly view: { registrationId: string; revision: string };
  readonly notice: { registrationId: string; revision: string };
  readonly status: { registrationId: string; revision: string };
}

/** A restore that found changed files, kept until the user overwrites or keeps them. */
interface Waiting {
  readonly targets: readonly Target[];
  readonly direction: Direction;
  readonly conflicts: Outcome["conflicts"];
}

/** The commands and the panel: what the user reads and presses. */
export class Consumer {
  private readonly revisions = new Map<string, string>();
  private readonly waiting = new Map<string, Waiting>();
  private readonly configs = new Map<string, Configuration>();
  private swept = false;
  /** The turn whose prompt the last undo or rewind freed, per session, until the panel shows it. */
  private readonly freed = new Map<string, Turn>();
  private readonly shown = new Map<string, string>();

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly registrations: Registrations,
    readonly checkpoints: Checkpoints,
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

  async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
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
      freed: this.freed.get(sessionId),
    });
    this.freed.delete(sessionId);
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
        root: { ...root, children },
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.registrations.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.registrations.view.revision,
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
    if (outcome.done.length > 0) {
      const index = this.checkpoints.store.load(sessionId);
      index.untold = { paths: [...new Set([...(index.untold?.paths ?? []), ...outcome.done])] };
      this.checkpoints.store.save(sessionId);
    }
    const unkept = [...new Set(targets.map((target) => target.turn))].reduce(
      (sum, turn) => sum + (turn.unkept ?? 0),
      0,
    );
    const skipped = outcome.unavailable.map((item) => `${item.path} (${item.why})`);
    const verb = direction === "undo" ? "Restored" : "Redid";
    return [
      outcome.done.length === 0
        ? `${verb} nothing.`
        : `${verb} ${plural(outcome.done.length, "file")}: ${outcome.done.slice(0, 6).join(", ")}${outcome.done.length > 6 ? ", …" : ""}.`,
      ...(skipped.length > 0 ? [`Could not put back: ${skipped.slice(0, 4).join("; ")}.`] : []),
      ...(unkept > 0
        ? [`${plural(unkept, "more file")} a command changed were not kept and stay as they are.`]
        : []),
    ].join(" ");
  }

  private async show(occurrenceId: string, scope: PluginHostScope, notice: string) {
    const config = await this.settings(occurrenceId, scope);
    await this.publish(occurrenceId, scope, config, notice);
    return { status: notice === "" ? "shown" : notice.slice(0, 256) };
  }

  /** `/rewind` shows the panel; `/undo` and `/redo` act on the last turn, then show it; `/checkpoints` shows the last turn's card. */
  async command(
    occurrenceId: string,
    scope: PluginHostScope,
    which: "rewind" | "undo" | "redo" | "checkpoints",
  ) {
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
      if (turn && config.editPromptOnUndo) this.freed.set(scope.sessionId, turn);
    } else if (which === "checkpoints") {
      const turn = turns.at(-1);
      notice = turn
        ? cardText(this.checkpoints.store, turn)
        : "The agent has changed no files yet.";
    } else if (which === "redo")
      notice = this.run(scope.sessionId, lastUndone(turns), "redo", config, false);
    const shown = await this.show(occurrenceId, scope, notice);
    await this.count(occurrenceId, scope, config);
    return shown;
  }

  /** A tool call ended: reads what it wrote before anyone else can edit the file. */
  async finished(occurrenceId: string, scope: PluginHostScope, callId: string) {
    if (!this.checkpoints.awaits(scope.sessionId, callId)) return;
    const config = await this.settings(occurrenceId, scope);
    this.checkpoints.finished(scope.sessionId, callId, config);
  }

  /** A run ended: shows the files its turn changed as a notification and refreshes the status line count. */
  async settled(occurrenceId: string, scope: PluginHostScope) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) return;
    this.checkpoints.settle(scope.sessionId, config);
    const turn = this.checkpoints
      .turns(scope.sessionId)
      .find((candidate) => candidate.id === scope.runId);
    if (turn && config.changesCard)
      await this.deliver(occurrenceId, scope, this.registrations.notice, {
        kind: "notification",
        target: this.target(scope),
        execution: this.execution(scope),
        key: {
          origin: this.instance.package.origin,
          packageId: this.instance.package.id,
          contributionId: NOTICE,
          generation: this.instance.generation,
        },
        severity: "info",
        text: cardText(this.checkpoints.store, turn).slice(0, 1024),
      });
    await this.count(occurrenceId, scope, config);
  }

  /** The status line's "+N -M": lines added and removed by every turn of the session not reverted. */
  private async count(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    let added = 0;
    let removed = 0;
    if (config.statusCount)
      for (const turn of this.checkpoints.turns(scope.sessionId)) {
        const counts = turnCounts(this.checkpoints.store, turn);
        added += counts.added;
        removed += counts.removed;
      }
    const label = added + removed === 0 ? "" : `+${added} -${removed}`;
    if ((this.shown.get(scope.sessionId) ?? "") === label) return;
    await this.deliver(occurrenceId, scope, this.registrations.status, {
      kind: "panel",
      view: {
        target: this.target(scope),
        execution: this.execution(scope),
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: STATUS,
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["text"],
        fallback: { kind: "text", text: label || "Checkpoints" },
        root: { kind: "text", nodeId: "count", text: label },
      },
    });
    this.shown.set(scope.sessionId, label);
  }

  private target(scope: PluginHostScope) {
    return {
      identity: {
        runtimeId: scope.runtimeId,
        historyId: scope.historyId,
        sessionId: scope.sessionId,
      },
      operationId: scope.operationId,
    };
  }

  private execution(scope: PluginHostScope) {
    return {
      profileId: scope.profileId,
      runId: scope.runId,
      generation: scope.generation,
      configRevision: scope.configRevision,
    };
  }

  /** Publishes one delivery; a registration's revision moves with every publication. */
  private async deliver(
    occurrenceId: string,
    scope: PluginHostScope,
    registration: { registrationId: string; revision: string },
    delivery: ContributionDelivery,
  ) {
    const key = JSON.stringify([registration.registrationId, scope.operationId, scope.runId]);
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? registration.revision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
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
      else if (kind === "w") {
        notice = this.run(
          sessionId,
          undoTargets(turns.slice(turns.indexOf(turn))),
          "undo",
          config,
          false,
        );
        this.freed.set(sessionId, turn);
      } else if (file && kind === "uf" && !file.undone)
        notice = this.run(sessionId, [{ turn, file }], "undo", config, false);
      else if (file && kind === "rf" && file.undone)
        notice = this.run(sessionId, [{ turn, file }], "redo", config, false);
    }
    await this.publish(occurrenceId, scope, config, notice);
    await this.count(occurrenceId, scope, config);
    return { status: notice.slice(0, 256) };
  }
}
