import { randomUUID } from "node:crypto";
import {
  confirmDialog,
  expectDialogValue,
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import {
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_LIST_CONTRIBUTION_ID,
  ADDRESS_WRITE_CONTRIBUTION_ID,
  addressRequest,
  addressWriteRequest,
  pageAddressText,
} from "@synthryn/sypi/sdk/addresses";
import { IDLE, root } from "./declarations.ts";
import { allHosts, isApproved, parseAdded, sandboxNote, type Host } from "./hosts.ts";
import { approvalChildren, interactionsOf, panelChildren, type Node } from "./panel.ts";
import {
  SpawnFailure,
  resolveHost,
  runProgram,
  runSsh,
  script,
  type ResolvedHost,
  type RunResult,
} from "./ssh.ts";
import { Refusal, hostName, plan, refused, resultOf } from "./tools.ts";
import { transfer, transferResult, type Direction } from "./transfer.ts";
import { realpathSync, renameSync, rmSync, statSync } from "node:fs";
import {
  MAX_ADDED,
  MAX_RECENT,
  agentSocketFor,
  applySetting,
  type Settings,
  assertStorable,
  omit,
  emptyState,
  parseState,
  type State,
} from "./state.ts";

/** The remote path an address names: absolute, except `~` and `~/...` which start at the remote home. */
const remotePathOf = (segments: readonly string[]): string => {
  const path = segments.join("/");
  return path === "~" || path.startsWith("~/") ? path : `/${path}`;
};

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const STATE_KEY = "ssh";

interface Context {
  viewRevision: string;
  notice: string;
  filter: string;
  /** The host the panel asks approval for, as it is shown there, instead of the list. */
  asking?: ResolvedHost | undefined;
}

export class SshConsumer {
  private readonly contexts = new Map<string, Context>();
  /** Sessions whose person opened /ssh, with the filter they typed: their panel follows the tool calls. */
  private readonly opened = new Map<string, string>();
  private lock: Promise<unknown> = Promise.resolve();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly clock: () => number = Date.now,
    /** The agent socket the host offered; used only once the user turns the agent on. */
    private readonly offeredAgent = "",
    /** The runtime's home (SYPI_PLUGIN_HOME); "" when the host gave none. */
    private readonly home = "",
    /** The workspace and the plugin data folder: transfers inside them need no question. */
    private readonly roots: readonly string[] = [],
  ) {}

  /** Each host with where ssh would really take it; one ssh cannot resolve stays unapproved. */
  // shortcut: one local `ssh -G` per host per listing; cache if long host lists feel slow.
  private resolveAll(hosts: Host[], stored: Settings): Promise<Host[]> {
    const settings = this.withAgent(stored);
    return Promise.all(
      hosts.map((host) => resolveHost(host, settings, this.home).catch(() => host)),
    );
  }

  /** The settings ssh runs with: the agent socket is filled in only with the user's consent. */
  private withAgent(settings: Settings): Settings {
    return { ...settings, agentSocket: agentSocketFor(settings, this.offeredAgent) };
  }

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
  private async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs = 5000) {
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
          value: toHostJson(state),
        });
        return state;
      } catch (error) {
        if (attempt >= 2) throw error;
      }
    }
  }

  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    let children: Node[];
    if (context.asking === undefined) {
      const { state } = await this.load(occurrenceId);
      children = panelChildren(
        await this.resolveAll(allHosts(state, this.home), state.settings),
        state,
        context.notice,
        this.clock(),
        context.filter,
        this.offeredAgent !== "",
        this.home !== "",
      );
    } else children = approvalChildren(context.asking, context.notice);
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

  /** Shows the panel again with what this call changed (Recent commands, last used) if the person has it open. */
  private async refreshPanel(occurrenceId: string, scope: PluginHostScope) {
    const filter = this.opened.get(scope.sessionId);
    if (filter === undefined) return;
    try {
      const context = this.context(scope);
      context.filter = filter;
      context.notice = "";
      await this.publish(occurrenceId, scope, context);
    } catch {
      // The command already ran; a stale panel must not turn its result into a failure.
    }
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

  /**
   * `@ssh-hosts` lists the hosts; `@ssh-hosts/<host>/<path>` reads a remote file or, for a folder
   * (a trailing `/`, or a path that is not a regular file), lists it one level. The path is absolute
   * unless it is `~` or starts with `~/` (the remote home). A refusal is the text. Long text pages with `?offset=`.
   */
  private async address(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const request = addressRequest(input);
    const { text } = await this.addressWhole(
      occurrenceId,
      scope,
      request.path,
      remainingMs,
      signal,
    );
    return { text: pageAddressText(text, request.query) };
  }

  private async addressWhole(
    occurrenceId: string,
    scope: PluginHostScope,
    address: string,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<{ text: string }> {
    const [host = "", ...rest] = address.split("/");
    if (host === "") return { text: await this.hostList(occurrenceId, scope, remainingMs, signal) };
    const path = remotePathOf(rest);
    const folder = rest.length === 0 || rest.at(-1) === "";
    const reading = folder
      ? undefined
      : ((await this.invoke(
          occurrenceId,
          scope,
          "ssh.read",
          { host, path },
          remainingMs,
          signal,
        )) as {
          refused: boolean;
          exitCode: number | null;
          content: string;
          stderr: string;
          truncated: boolean;
        });
    if (reading !== undefined && !reading.refused && reading.exitCode === 0)
      return {
        text: reading.truncated ? `${reading.content}\n[cut at the output cap]` : reading.content,
      };
    // Only "not a regular file" can mean a folder; every other failure is the answer.
    if (reading !== undefined && (reading.refused || reading.exitCode !== 66))
      return { text: `Not read: ${reading.stderr || `exit ${reading.exitCode}`}` };
    const listed = (await this.invoke(
      occurrenceId,
      scope,
      "ssh.ls",
      { host, path },
      remainingMs,
      signal,
    )) as {
      refused: boolean;
      exitCode: number | null;
      entries: { name: string; type: string }[];
      stderr: string;
      truncated: boolean;
    };
    if (listed.refused || listed.exitCode !== 0)
      return { text: `Not read: ${reading?.stderr || listed.stderr || `exit ${listed.exitCode}`}` };
    const names = listed.entries.map((entry) =>
      entry.type === "dir" ? `${entry.name}/` : entry.name,
    );
    return {
      text:
        (names.length === 0 ? "(empty folder)" : names.join("\n")) +
        (listed.truncated ? "\n[more entries not shown]" : ""),
    };
  }

  private async listHosts(
    occurrenceId: string,
    scope: PluginHostScope,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<{ alias: string; target: string; approved: boolean }[]> {
    const { hosts } = (await this.invoke(
      occurrenceId,
      scope,
      "ssh.hosts",
      {},
      remainingMs,
      signal,
    )) as { hosts: { alias: string; target: string; approved: boolean }[] };
    return hosts;
  }

  private async hostList(
    occurrenceId: string,
    scope: PluginHostScope,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<string> {
    const hosts = await this.listHosts(occurrenceId, scope, remainingMs, signal);
    if (hosts.length === 0) return "No remote hosts. Add one in /ssh.";
    return hosts
      .map(
        (host) => `${host.alias}/  ${host.target}  ${host.approved ? "approved" : "not approved"}`,
      )
      .join("\n");
  }

  /** The approved hosts as `@ssh-hosts/<host>` entries, for completion and container search. */
  private async addressList(
    occurrenceId: string,
    scope: PluginHostScope,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const hosts = await this.listHosts(occurrenceId, scope, remainingMs, signal);
    return {
      entries: hosts
        .filter((host) => host.approved)
        .map((host) => ({ path: host.alias, detail: host.target.slice(0, 200) })),
    };
  }

  /** `@ssh-hosts/<host>/<path>`: creates or replaces a remote text file on an approved host. */
  private async addressWrite(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const { path: address, content } = addressWriteRequest(input);
    const [host = "", ...rest] = address.split("/");
    if (host === "" || rest.length === 0 || rest.at(-1) === "")
      throw new Error("Name a file: @ssh-hosts/<host>/<path>");
    const path = remotePathOf(rest);
    try {
      const done = (await this.run(
        occurrenceId,
        scope,
        "ssh.write",
        { host, path, content },
        remainingMs,
        signal,
      )) as { exitCode: number | null; stderr: string };
      if (done.exitCode !== 0)
        throw new Error(`Not written: ${done.stderr || `exit ${done.exitCode}`}`);
    } catch (error) {
      // A refusal ran nothing on the host; the model needs the reason, not a success text.
      throw error instanceof Refusal ? new Error(error.message) : error;
    }
    return { text: `wrote ${Buffer.byteLength(content)} bytes to ${host}:${path}` };
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (tool === ADDRESS_CONTRIBUTION_ID)
      return this.address(occurrenceId, scope, input, remainingMs, signal);
    if (tool === ADDRESS_LIST_CONTRIBUTION_ID)
      return this.addressList(occurrenceId, scope, remainingMs, signal);
    if (tool === ADDRESS_WRITE_CONTRIBUTION_ID)
      return this.addressWrite(occurrenceId, scope, input, remainingMs, signal);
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
    // A state-read failure happens before anything reaches the remote host.
    const { state } = await this.load(occurrenceId).catch((error: unknown) => {
      throw new Refusal(`Cannot read the SSH host settings: ${String(error)}`);
    });
    const hosts = allHosts(state, this.home);
    if (tool === "ssh.hosts")
      return {
        hosts: (await this.resolveAll(hosts, state.settings)).map((host) => ({
          alias: host.alias,
          target: host.target,
          source: host.source,
          approved: isApproved(state, host),
          lastUsed: state.usage[host.alias]?.at ?? null,
        })),
      };
    const alias = hostName(args);
    const found = hosts.find((candidate) => candidate.alias === alias);
    if (!found)
      throw new Refusal(
        `Unknown host "${alias}". Use ssh.hosts for the available hosts.${sandboxNote()}`,
      );
    // Resolved on every call, so an edit to any config file is seen before anything is sent.
    const host = await resolveHost(found, this.withAgent(state.settings), this.home).catch(
      (error: unknown) => {
        throw new Refusal(error instanceof Error ? error.message : String(error));
      },
    );
    if (tool === "ssh.upload" || tool === "ssh.download") {
      const direction: Direction = tool === "ssh.upload" ? "upload" : "download";
      await this.requireApproved(
        occurrenceId,
        scope,
        state,
        host,
        `${direction} ${JSON.stringify(args["remotePath"])}`,
      );
      return this.transferFile(
        occurrenceId,
        scope,
        host,
        direction,
        args,
        state.settings,
        remainingMs,
        signal,
      );
    }
    const planned = plan(tool, args, state.settings, remainingMs);
    const { remote } = planned;
    await this.requireApproved(occurrenceId, scope, state, host, `run: ${remote.display}`);
    let result: RunResult;
    try {
      result = await runSsh(host, this.withAgent(state.settings), remote.text, {
        timeoutMs: planned.timeoutSeconds * 1000,
        outputBytes: planned.outputBytes,
        home: this.home,
        ...(planned.input === undefined ? {} : { input: planned.input }),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      // ssh never started, so nothing ran on the remote host.
      throw error instanceof SpawnFailure ? new Refusal(error.message) : error;
    }
    await this.remember(occurrenceId, host, tool, remote.display, result);
    await this.refreshPanel(occurrenceId, scope);
    return resultOf(tool, args, host, planned, result);
  }

  /** A host must be approved by the user in /ssh before anything is sent to it. */
  private async requireApproved(
    occurrenceId: string,
    scope: PluginHostScope,
    state: State,
    host: Host,
    what: string,
  ): Promise<void> {
    if (isApproved(state, host)) return;
    const notice = `${host.alias} wants to ${what.slice(0, 200)}. Press Approve ${host.alias}, then ask again.`;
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

  private async transferFile(
    occurrenceId: string,
    scope: PluginHostScope,
    host: Host,
    direction: Direction,
    args: { readonly [key: string]: PluginHostJson },
    stored: Settings,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const settings = this.withAgent(stored);
    const options = (outputBytes: number, seconds: number) => ({
      timeoutMs: seconds * 1000,
      outputBytes,
      home: this.home,
      ...(signal ? { signal } : {}),
    });
    const available = Math.max(1, Math.floor(remainingMs / 1000) - 2);
    const outcome = await transfer(direction, args, host, settings, this.home, {
      ssh: (remote) =>
        runSsh(host, settings, remote, options(64, Math.min(settings.execTimeout, available))),
      scp: (argv, stop) =>
        runProgram(settings.scpPath, argv, settings, {
          ...options(0, Math.min(settings.maxTimeout, available)),
          signal: AbortSignal.any([stop, signal].filter((s) => s !== undefined)),
        }),
      stat: (path) => {
        try {
          const info = statSync(path);
          return {
            kind: info.isFile() ? "file" : info.isDirectory() ? "dir" : "other",
            size: info.size,
          };
        } catch {
          return undefined;
        }
      },
      realpath: (path) => {
        try {
          return realpathSync.native(path);
        } catch {
          return undefined;
        }
      },
      roots: this.roots,
      rename: renameSync,
      remove: (path) => rmSync(path, { force: true }),
      confirm: async (title, message) => {
        try {
          const value = await this.effect(
            occurrenceId,
            confirmDialog(title, {
              message: message.slice(0, 700),
              confirmLabel: "Allow",
              declineLabel: "Refuse",
            }),
            remainingMs,
          );
          return expectDialogValue(value).confirmed === true;
        } catch {
          return false;
        }
      },
    }).catch((error: unknown) => {
      // Neither ssh nor scp started, so nothing moved.
      throw error instanceof SpawnFailure ? new Refusal(error.message) : error;
    });
    if (outcome.result !== undefined) {
      await this.remember(
        occurrenceId,
        host,
        `ssh.${direction}`,
        `${direction} ${JSON.stringify(args["remotePath"])}`,
        outcome.result,
      );
      await this.refreshPanel(occurrenceId, scope);
    }
    return transferResult(args, host, outcome);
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
    context.asking = undefined;
    this.opened.set(scope.sessionId, context.filter);
    await this.publish(occurrenceId, scope, context);
    return { status: "shown" };
  }

  private async check(occurrenceId: string, host: Host, state: State): Promise<string> {
    const settings = state.settings;
    let notice: string;
    let ok = false;
    let ms = 0;
    try {
      const result = await runSsh(host, this.withAgent(settings), script("true", "true").text, {
        timeoutMs: (settings.connectTimeout + 3) * 1000,
        outputBytes: 100,
        home: this.home,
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
      : `${host.alias} is unreachable: ${notice}${sandboxNote()}`;
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    if (params.scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const context = this.context(params.scope);
    const { value, nodeId, occurrenceId } = params;
    // An alias holds no colon.
    const [verb, alias, digest] = nodeId.split(":");
    context.asking = undefined;
    try {
      const { state } = await this.load(occurrenceId);
      const hosts = allHosts(state, this.home);
      const host = hosts.find((candidate) => candidate.alias === alias);
      if (value.kind === "press" && (nodeId === "agent:on" || nodeId === "agent:off")) {
        const on = nodeId === "agent:on";
        if (on && this.offeredAgent === "")
          throw new Error(
            "SyPi was not given an SSH agent socket. Set agentSocket to one instead.",
          );
        await this.update(occurrenceId, (next) => {
          next.settings.useAgent = on;
        });
        context.notice = on
          ? "ssh may now use your SSH agent."
          : "ssh no longer uses your SSH agent.";
      } else if (value.kind === "press" && host && verb === "check")
        context.notice = await this.check(occurrenceId, host, state);
      else if (value.kind === "press" && nodeId === "back") context.notice = "";
      else if (value.kind === "press" && host && (verb === "review" || verb === "approve")) {
        const at = this.clock();
        const now = await resolveHost(host, this.withAgent(state.settings), this.home);
        if (verb === "review" || digest !== now.approval) {
          context.asking = now;
          context.notice =
            verb === "review"
              ? `Read where ssh goes for ${host.alias}, then press Approve ${host.alias}.`
              : `Not approved: what ssh would use for ${host.alias} changed since it was shown. Read it again.`;
        } else {
          await this.update(occurrenceId, (next) => {
            next.approved[host.alias] = { at, target: digest };
          });
          context.notice = `${host.alias} approved. SyPi may now run commands on it.`;
        }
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
