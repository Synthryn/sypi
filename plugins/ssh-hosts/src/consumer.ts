import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import type { ContributionDelivery, ContributionDescriptor } from "sypi/sdk/contributions";
import { allHosts, approvalKey, isApproved, parseAdded, type Host } from "./hosts.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import { runSsh, script, type RunResult } from "./ssh.ts";
import { Refusal, hostName, plan, refused, resultOf } from "./tools.ts";
import {
  MAX_ADDED,
  MAX_RECENT,
  applySetting,
  assertStorable,
  omit,
  emptyState,
  parseState,
  type State,
} from "./state.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export const commandHandler = { id: "ssh", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "ssh-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
const IDLE = "Use /ssh to manage remote hosts.";
const root = {
  kind: "group" as const,
  nodeId: "ssh",
  label: "Remote hosts",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

// The host validates tool declarations against the reviewed manifest before registering them.
export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
  {
    kind: "command",
    contributionId: "ssh",
    name: "ssh",
    description: "Manage remote hosts: approval, reachability, added hosts and limits",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "ssh-view",
    viewId: "ssh",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];

const STATE_KEY = "ssh";

interface Context {
  viewRevision: string;
  notice: string;
  filter: string;
}

export class SshConsumer {
  private readonly contexts = new Map<string, Context>();
  private lock: Promise<unknown> = Promise.resolve();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly clock: () => number = Date.now,
  ) {}

  private key(scope: PluginHostScope) {
    return JSON.stringify([scope.operationId, scope.runId]);
  }
  private context(scope: PluginHostScope): Context {
    const key = this.key(scope);
    const known = this.contexts.get(key);
    if (known) return known;
    const fresh = { viewRevision: this.view.revision, notice: "", filter: "" };
    this.contexts.set(key, fresh);
    return fresh;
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
  private async load(occurrenceId: string): Promise<{ state: State; revision: string | null }> {
    const loaded = await this.effect(occurrenceId, { kind: "state.read", key: STATE_KEY });
    const entry = loaded as { revision?: unknown; value?: unknown } | null;
    if (!entry || !(entry.revision === null || typeof entry.revision === "string"))
      throw new Error("Invalid state response");
    return {
      state: entry.revision === null ? emptyState() : parseState(entry.value),
      revision: entry.revision,
    };
  }
  /** Read-modify-write under a local lock; a lost cross-process race re-reads and retries. */
  private update(occurrenceId: string, change: (state: State) => void): Promise<State> {
    const run = (async () => {
      await this.lock;
      return this.write(occurrenceId, change);
    })();
    this.lock = run.catch(() => {});
    return run;
  }
  private async write(occurrenceId: string, change: (state: State) => void): Promise<State> {
    for (let attempt = 0; ; attempt++) {
      const { state, revision } = await this.load(occurrenceId);
      change(state);
      assertStorable(state);
      try {
        await this.effect(occurrenceId, {
          kind: "state.compare-exchange",
          key: STATE_KEY,
          expectedRevision: revision,
          value: state as unknown as PluginHostJson,
        });
        return state;
      } catch (error) {
        if (attempt >= 2) throw error;
      }
    }
  }

  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const { state } = await this.load(occurrenceId);
    const children = panelChildren(
      allHosts(state),
      state,
      context.notice,
      this.clock(),
      context.filter,
    );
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
          viewId: "ssh",
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: context.notice === "" ? IDLE : context.notice },
        root: { ...root, children } as never,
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

  private async remember(
    occurrenceId: string,
    host: Host,
    tool: string,
    command: string,
    result: RunResult,
  ) {
    try {
      await this.update(occurrenceId, (state) => {
        const at = this.clock();
        state.usage[host.alias] = { at, exitCode: result.exitCode };
        state.recent = [
          {
            at,
            alias: host.alias,
            tool,
            command: command.slice(0, 160),
            durationMs: result.durationMs,
            exitCode: result.exitCode,
          },
          ...state.recent,
        ].slice(0, MAX_RECENT);
      });
    } catch {
      // The command already ran; losing a history line must not turn its result into a failure.
    }
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    try {
      return await this.run(occurrenceId, scope, tool, input, remainingMs, signal);
    } catch (error) {
      if (!(error instanceof Refusal) || tool === "ssh.hosts") throw error;
      const args = input && typeof input === "object" && !Array.isArray(input) ? input : {};
      return refused(tool, args as { readonly [key: string]: PluginHostJson }, error.message);
    }
  }

  private async run(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Refusal("Profile mismatch");
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Refusal("Invalid input");
    const args = input as { readonly [key: string]: PluginHostJson };
    const { state } = await this.load(occurrenceId);
    const hosts = allHosts(state);
    if (tool === "ssh.hosts")
      return {
        hosts: hosts.map((host) => ({
          alias: host.alias,
          target: host.target,
          source: host.source,
          approved: isApproved(state, host),
          lastUsed: state.usage[host.alias]?.at ?? null,
        })),
      };
    const alias = hostName(args);
    const host = hosts.find((candidate) => candidate.alias === alias);
    if (!host) throw new Refusal(`Unknown host "${alias}". Use ssh.hosts for the available hosts.`);
    const planned = plan(tool, args, state.settings, remainingMs);
    const { remote } = planned;
    if (!isApproved(state, host)) {
      const notice = `${host.alias} wants to run: ${remote.display.slice(0, 200)}. Press Approve ${host.alias}, then ask again.`;
      try {
        const context = this.context(scope);
        context.notice = notice;
        await this.publish(occurrenceId, scope, context);
      } catch {
        // The refusal below carries the same instruction when no panel can be shown.
      }
      throw new Refusal(
        `Host "${host.alias}" is not approved. Ask the user to press Approve ${host.alias} in /ssh, then retry.`,
      );
    }
    const result = await runSsh(host, state.settings, remote.text, {
      timeoutMs: planned.timeoutSeconds * 1000,
      outputBytes: planned.outputBytes,
      ...(signal ? { signal } : {}),
    });
    await this.remember(occurrenceId, host, tool, remote.display, result);
    return resultOf(tool, args, host, planned, result);
  }

  /** `/ssh [filter]`: shows the panel; the text filters the host list. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 128)
    )
      throw new Error("Use /ssh [filter]");
    const context = this.context(scope);
    context.filter = typeof argument === "string" ? argument.trim() : "";
    context.notice = "";
    await this.publish(occurrenceId, scope, context);
    return { status: "shown" };
  }

  private async check(occurrenceId: string, host: Host, state: State): Promise<string> {
    const settings = state.settings;
    let notice: string;
    let ok = false;
    let ms = 0;
    try {
      const result = await runSsh(host, settings, script("true", "true").text, {
        timeoutMs: (settings.connectTimeout + 3) * 1000,
        outputBytes: 100,
      });
      ms = result.durationMs;
      ok = result.exitCode === 0;
      notice = ok
        ? ""
        : result.timedOut
          ? "timed out"
          : (result.stderr.split("\n")[0]?.trim() || `exit ${result.exitCode}`).slice(0, 120);
    } catch (error) {
      notice = error instanceof Error ? error.message.slice(0, 120) : "failed";
    }
    const at = this.clock();
    await this.update(occurrenceId, (next) => {
      next.reach[host.alias] = { at, ok, ms, note: notice };
    });
    return ok
      ? `${host.alias} is reachable (${ms} ms).`
      : `${host.alias} is unreachable: ${notice}`;
  }

  /** Panel actions: check, approve, revoke, remove, add host, change a setting. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    if (params.scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const context = this.context(params.scope);
    const { value, nodeId, occurrenceId } = params;
    const [verb, ...rest] = nodeId.split(":");
    const alias = rest.join(":");
    try {
      const { state } = await this.load(occurrenceId);
      const hosts = allHosts(state);
      const host = hosts.find((candidate) => candidate.alias === alias);
      if (value.kind === "press" && host && verb === "check")
        context.notice = await this.check(occurrenceId, host, state);
      else if (value.kind === "press" && host && verb === "approve") {
        const at = this.clock();
        await this.update(occurrenceId, (next) => {
          next.approved[host.alias] = { at, target: approvalKey(host) };
        });
        context.notice = `${host.alias} approved. SyPi may now run commands on it.`;
      } else if (value.kind === "press" && host && verb === "revoke") {
        await this.update(occurrenceId, (next) => {
          next.approved = omit(next.approved, host.alias);
        });
        context.notice = `${host.alias} approval revoked.`;
      } else if (value.kind === "press" && host?.source === "added" && verb === "remove") {
        await this.update(occurrenceId, (next) => {
          next.added = next.added.filter((entry) => entry.alias !== host.alias);
          next.approved = omit(next.approved, host.alias);
          next.usage = omit(next.usage, host.alias);
          next.reach = omit(next.reach, host.alias);
        });
        context.notice = `${host.alias} removed.`;
      } else if (value.kind === "input" && nodeId === "add") {
        const added = parseAdded(value.text);
        if (hosts.some((entry) => entry.alias === added.alias))
          throw new Error(`${added.alias} already exists`);
        if (state.added.length >= MAX_ADDED) throw new Error("Too many added hosts");
        await this.update(occurrenceId, (next) => {
          next.added.push(added);
        });
        context.notice = `${added.alias} added. Approve it before SyPi can use it.`;
      } else if (value.kind === "input" && nodeId === "set") {
        const settings = applySetting(state.settings, value.text);
        await this.update(occurrenceId, (next) => {
          next.settings = settings;
        });
        context.notice = "Setting saved.";
      } else throw new Error("That host no longer exists or the action is not supported");
    } catch (error) {
      context.notice = `Not changed: ${error instanceof Error ? error.message : String(error)}`;
    }
    await this.publish(occurrenceId, params.scope, context);
    return { status: context.notice };
  }
}
