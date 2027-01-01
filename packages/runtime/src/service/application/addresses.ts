import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { todoSessionKey } from "../../tools/todo.ts";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_LIST_CONTRIBUTION_ID,
  ADDRESS_LIST_MAX_ENTRIES,
  ADDRESS_WRITE_CONTRIBUTION_ID,
} from "../../../../plugin-sdk/src/addresses.ts";
import { META_KIND_NAMES } from "../../../../protocol/src/meta-address.ts";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import type { ContributionRecord } from "../../../../protocol/src/plugin-contribution-snapshot.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import type { AddressRuntime, PluginAddressPort } from "../../addresses/runtime.ts";
import { createAddressRuntime } from "../../addresses/index.ts";
import { helpToolsFrom, type PluginInfo } from "../../addresses/kinds-info.ts";
import { TOOL_DEFINITIONS } from "../../agent/file-turn.ts";
import { MAX_SUMMARY_LENGTH } from "../../addresses/spec.ts";
import { contributionToolAliases } from "../../plugins/contribution-registry.ts";
import { createArtifactStore } from "../../addresses/kinds-runtime.ts";
import { type ChildAgent, type TranscriptTurn } from "../../addresses/kinds-session.ts";
import {
  AddressError,
  lineRange,
  type AddressAvailability,
  type AddressRun,
} from "../../addresses/types.ts";
import type { CommandOwner, HostScope } from "../../plugins/dispatch.ts";
import { profileSettings, readsWorkspace } from "../../addresses/run.ts";
import { openPrivateSubdirectory } from "../../storage/private-files.ts";
import type { HistoryPart, HistoryPosition } from "../../sessions/history-page.ts";
import type { ChildWorkSnapshot } from "../../../../protocol/src/child-work-contract.ts";
import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { ImportedHistoryStore } from "../../migration/history/store.ts";
import { importedTurns } from "../../migration/history/turns.ts";
import { storedAttachments } from "../../sessions/stored-attachments.ts";
import { profilePluginPackages } from "../../profiles/plugin-packages.ts";
import { displayText } from "../../sessions/user-context.ts";
import { childProgress } from "./child-progress.ts";
import { retargetChild } from "./child-retarget.ts";
import { providerBindingForReferences } from "./provider-binding.ts";
import { controlValue, notify } from "./rpc-frames.ts";
import { mcpAddressPort, settingsChangePort } from "./address-ports.ts";
import { builtinRedact } from "../../tools/har/query.ts";
import { parseSessionState } from "../../sessions/session-state.ts";
import { sessionIdentity } from "./session-state.ts";
import { homeOfSession } from "./session-home.ts";
import type { RuntimeContext } from "./context.ts";
import { sharesWith } from "./private-work.ts";
import { wakeSession } from "./agent-wake.ts";
import { clientOfJob, clientOfRun } from "./run-window.ts";
import { deliverJobNotice } from "./job-delivery.ts";

const MAX_HISTORY_PAGES = 64;
/** The contributions that make a package's address kind; they are not tools a model calls. */
const ADDRESS_CONTRIBUTION_IDS = [
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_WRITE_CONTRIBUTION_ID,
  ADDRESS_LIST_CONTRIBUTION_ID,
];
/** The namespace a package's kind takes: its id without a scope, as a lowercase name. */
const NAMESPACE = /^[a-z][a-z0-9-]{0,31}$/u;

/** A package's list path is dropped, not repaired, when it is too long, has control characters or has `.`, `..` or empty segments. */
const validListPath = (path: string): boolean =>
  path.length <= 512 &&
  !/\p{Cc}/u.test(path) &&
  path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

/** The bundled docs: next to the sources, or one level further up in a published package. */
function docsDirectory(): string | undefined {
  return ["../../../../../docs", "../../../../../../docs"]
    .map((relative) => fileURLToPath(new URL(relative, import.meta.url)))
    .find((path) => existsSync(path));
}

/** Oldest-first messages of a session; a message the journal pages in chunks is joined again. `cut` when the oldest messages were not reached. */
async function readTranscriptPages(
  ctx: RuntimeContext,
  identity: EventHistoryIdentity,
  profileId: string,
): Promise<{ messages: { id: string; role: "user" | "assistant"; text: string }[]; cut: boolean }> {
  const pages: (readonly HistoryPart[])[] = [];
  let before: HistoryPosition | null = null;
  let cut = false;
  for (let index = 0; index < MAX_HISTORY_PAGES; index++) {
    const page = await ctx.journal.pageConversationHistory(identity, profileId, before, 8);
    pages.unshift(page.entries);
    if (page.before === null) break;
    before = page.before;
    cut = index === MAX_HISTORY_PAGES - 1;
  }
  const messages: { id: string; role: "user" | "assistant"; text: string }[] = [];
  for (const part of pages.flat()) {
    const last = messages.at(-1);
    if (last?.id === part.messageId) last.text += part.content;
    else messages.push({ id: part.messageId, role: part.kind, text: part.content });
  }
  return { messages, cut };
}

async function readTranscript(
  ctx: RuntimeContext,
  identity: EventHistoryIdentity,
  profileId: string,
): Promise<readonly TranscriptTurn[]> {
  return (await readTranscriptPages(ctx, identity, profileId)).messages;
}

/** The hosts a run's package calls go to: its profile's, in the folder it was admitted in. */
function hostScopeOf(run: AddressAvailability): HostScope {
  return run.workspaceIdentity === undefined
    ? { profileId: run.profileId }
    : { profileId: run.profileId, workspaceIdentity: run.workspaceIdentity };
}

/** Packages' `@<package>/...` kinds: a read-only tool contribution named `address` of each live package, plus an `address-write` one that makes the kind writable. */
export function pluginAddresses(ctx: RuntimeContext): PluginAddressPort | undefined {
  const route = ctx.options.pluginRoute;
  if (route === undefined) return undefined;
  const declared = (run: AddressAvailability) => {
    const found = new Map<
      string,
      {
        read: ContributionRecord;
        write?: ContributionRecord | undefined;
        list?: ContributionRecord | undefined;
      }
    >();
    const writes = new Map<string, ContributionRecord>();
    const lists = new Map<string, ContributionRecord>();
    const records = route.dispatcher
      .discover(hostScopeOf(run))
      .toSorted((a, b) => a.key.packageId.localeCompare(b.key.packageId));
    for (const record of records) {
      const { descriptor } = record;
      if (descriptor.kind !== "tool") continue;
      if (descriptor.contributionId === ADDRESS_WRITE_CONTRIBUTION_ID) {
        if (descriptor.consent.readOnly !== true) writes.set(record.key.packageId, record);
        continue;
      }
      if (descriptor.contributionId === ADDRESS_LIST_CONTRIBUTION_ID) {
        if (descriptor.consent.readOnly === true) lists.set(record.key.packageId, record);
        continue;
      }
      if (
        descriptor.contributionId !== ADDRESS_CONTRIBUTION_ID ||
        descriptor.consent.readOnly !== true
      )
        continue;
      const name = record.key.packageId.split("/").at(-1)?.toLowerCase() ?? "";
      // A core kind and the first package to take a name keep it; no package can shadow either.
      if (NAMESPACE.test(name) && !found.has(name) && !META_KIND_NAMES.includes(name))
        found.set(name, { read: record });
    }
    // The two tools of a package come in either order, so pair them once all are seen.
    for (const entry of found.values()) {
      entry.write = writes.get(entry.read.key.packageId);
      entry.list = lists.get(entry.read.key.packageId);
    }
    return found;
  };
  const call = async (
    run: AddressRun,
    kind: string,
    record: ContributionRecord,
    input: { readonly [key: string]: string },
  ): Promise<Record<string, unknown>> => {
    const owner: CommandOwner = {
      identity: run.scope.identity,
      ...hostScopeOf(run),
      configRevision: run.configRevision,
      submissionId: run.scope.submissionId,
      clientId: run.scope.clientId,
      admittedConfig: controlValue(run.profile) as PluginHostJson,
      permissionCeiling: route.permissions(hostScopeOf(run)),
    };
    const result = await route.dispatcher.invokeTool(
      { registrationId: record.registrationId, expectedRevision: record.revision },
      input,
      owner,
      run.runId,
      run.signal,
    );
    const output = result.output;
    if (result.status !== "completed" || !isRecord(output))
      throw new AddressError(
        `@${kind}: the package gave no text (${result.status}${result.reason === undefined ? "" : `: ${result.reason.slice(0, 300)}`})`,
      );
    return output;
  };
  const callText = async (
    run: AddressRun,
    kind: string,
    record: ContributionRecord,
    input: { readonly [key: string]: string },
  ): Promise<string> => {
    const output = await call(run, kind, record, input);
    if (typeof output["text"] !== "string")
      throw new AddressError(`@${kind}: the package gave no text`);
    return output["text"];
  };
  return {
    kinds: (run) => [...declared(run).keys()],
    summary(run, kind) {
      const text = declared(run).get(kind)?.read.descriptor;
      // The package's own words reach the model's instructions: one clipped line, no control characters.
      const line =
        text?.kind === "tool"
          ? text.description
              .replace(/[\p{Cc}\s]+/gu, " ")
              .trim()
              .slice(0, MAX_SUMMARY_LENGTH)
          : "";
      return line === "" ? undefined : line;
    },
    writable: (run, kind) => declared(run).get(kind)?.write !== undefined,
    lists: (run, kind) => declared(run).get(kind)?.list !== undefined,
    async list(run, kind) {
      const record = declared(run).get(kind)?.list;
      if (record === undefined) return [];
      const output = await call(run, kind, record, { path: "", query: "" });
      const entries: unknown[] = Array.isArray(output["entries"]) ? output["entries"] : [];
      return entries
        .slice(0, ADDRESS_LIST_MAX_ENTRIES)
        .flatMap((entry): { path: string; detail: string }[] =>
          isRecord(entry) && typeof entry["path"] === "string" && validListPath(entry["path"])
            ? [
                {
                  path: entry["path"],
                  detail:
                    typeof entry["detail"] === "string"
                      ? entry["detail"]
                          .replace(/[\p{Cc}\s]+/gu, " ")
                          .trim()
                          .slice(0, 200)
                      : "",
                },
              ]
            : [],
        );
    },
    async read(run, kind, address) {
      const record = declared(run).get(kind)?.read;
      if (record === undefined) throw new AddressError(`@${kind}: that package is not enabled`);
      const text = await callText(run, kind, record, {
        path: address.path.join("/"),
        query: new URLSearchParams(address.query).toString(),
      });
      return lineRange(text, address.range);
    },
    async write(run, kind, address, content) {
      const record = declared(run).get(kind)?.write;
      if (record === undefined)
        throw new AddressError(`@${kind} is read-only: its package declares no address write`);
      return callText(run, kind, record, {
        path: address.path.join("/"),
        query: new URLSearchParams(address.query).toString(),
        content,
      });
    },
  };
}

/** The tools of the packages live for a profile as `@help/<tool>` shows them, under the names a model calls them by. */
export function packageHelpTools(ctx: RuntimeContext, scope: HostScope) {
  const route = ctx.options.pluginRoute;
  if (route === undefined) return [];
  const tools = route.dispatcher
    .discover(scope)
    .flatMap((record) =>
      record.descriptor.kind === "tool" &&
      !ADDRESS_CONTRIBUTION_IDS.includes(record.descriptor.contributionId)
        ? [{ key: record.key, descriptor: record.descriptor }]
        : [],
    )
    .toSorted((a, b) => a.key.packageId.localeCompare(b.key.packageId));
  const aliases = contributionToolAliases(tools.map((tool) => tool.key));
  return helpToolsFrom(
    tools.map((tool, index) => ({
      name: aliases[index],
      description: tool.descriptor.description,
      parameters: tool.descriptor.inputSchema,
    })),
  );
}

/** Points `@kind/...` at the stores this runtime holds; every read goes through the ports below at call time. */
export function installAddresses(ctx: RuntimeContext): void {
  const installed = (profileId: string): readonly PluginInfo[] =>
    ctx.installedForProfile(profileId).packages.map((pkg) => {
      const manifest = pkg.binding.manifest;
      return {
        id: manifest.identity.id,
        version: manifest.identity.version,
        enabled: pkg.enabled,
        state: pkg.state,
        name: manifest.displayName ?? manifest.identity.id,
        commands: manifest.commands.map((command) => `/${command.name}  ${command.description}`),
        tools: manifest.tools.map((tool) => ({
          id: tool.contributionId,
          description: tool.description,
        })),
        hooks: manifest.hooks.map((hook) => hook.event),
        surfaces: manifest.ui.surfaces,
        capabilities: manifest.requestedCapabilities,
      };
    });
  const running = (): Set<string> =>
    new Set([...ctx.activeTurns.values()].map((turn) => turn.session.identity.sessionId));
  const session = (id: string, profileId: string) =>
    [...ctx.sessions.values()].find(
      (current) => current.identity.sessionId === id && current.profile.id === profileId,
    );
  /** What a stored text shows a reader: built-in patterns, then the runtime's held and stored secrets. */
  const maskedText = (text: string) => ctx.redactor.text("transcript", builtinRedact(text));
  /**
   * A session of this profile this runtime does not hold open, read from the journal without
   * opening it. A session started while private, another profile's, and an unknown id read as
   * absent.
   */
  const storedTranscript = async (
    id: string,
    profileId: string,
  ): Promise<readonly TranscriptTurn[] | undefined> => {
    const identity = sessionIdentity(ctx.stateDirectory, id);
    if ((await homeOfSession(ctx, id)) !== profileId) return undefined;
    if (parseSessionState(await ctx.journal.readSessionState(identity)).private === true)
      return undefined;
    const { messages } = await readTranscriptPages(ctx, identity, profileId);
    return messages.length === 0
      ? undefined
      : messages.map((turn) => ({
          role: turn.role,
          text: maskedText(turn.role === "user" ? displayText(turn.text) : turn.text),
        }));
  };
  const imports = () => new ImportedHistoryStore(join(ctx.stateDirectory, "imported-history"));
  /** Stored turns as a reader sees them: what the person typed (no attached bytes), redacted. */
  const stored = (turns: readonly TranscriptTurn[]): TranscriptTurn[] =>
    turns.map((turn) => ({
      role: turn.role,
      text: ctx.redactor.text(
        "transcript",
        turn.role === "user" ? displayText(turn.text) : turn.text,
      ),
    }));
  const modelName = (ref: { credentialReference: string; modelReference: string }) =>
    providerBindingForReferences(ref.credentialReference, ref.modelReference, ctx.providers)
      ?.selection.model;
  const childAgent = (snapshot: ChildWorkSnapshot): ChildAgent => {
    const live = ctx.childWork.retargetable(snapshot.child.execution.runId);
    const model = modelName(snapshot.role);
    const next = live?.next;
    const nextModel = next === undefined ? undefined : modelName(next);
    return {
      ...snapshot,
      ...childProgress(ctx, snapshot),
      ...(model === undefined ? {} : { model }),
      ...(next === undefined || nextModel === undefined
        ? {}
        : { next: { model: nextModel, effort: next.effort } }),
    };
  };
  const runtime: AddressRuntime = createAddressRuntime({
    jobs: ctx.runTools.jobs,
    artifacts: createArtifactStore(() =>
      openPrivateSubdirectory(ctx.stateDirectory, ctx.workspaceDirectory, "address-out"),
    ),
    docsDirectory: docsDirectory(),
    inbox: ctx.runTools.addresses.inbox,
    agents: {
      children: (sessionId) => {
        // A subagent's own session reaches the tree of the session that started it.
        const all = [...ctx.childSnapshots.values()];
        let root = sessionId;
        for (
          let up = all.find((snapshot) => snapshot.child.identity.sessionId === root);
          up !== undefined && up.parent.identity.sessionId !== root;
          up = all.find((snapshot) => snapshot.child.identity.sessionId === root)
        )
          root = up.parent.identity.sessionId;
        // Every descendant, nested subagents included.
        const sessions = new Set([root]);
        const found = new Set<ChildWorkSnapshot>();
        for (let grew = true; grew;) {
          grew = false;
          for (const snapshot of all)
            if (!found.has(snapshot) && sessions.has(snapshot.parent.identity.sessionId)) {
              found.add(snapshot);
              sessions.add(snapshot.child.identity.sessionId);
              grew = true;
            }
        }
        return [...found].map(childAgent);
      },
      peers: (except, profileId) =>
        [...ctx.sessions.values()]
          .filter(
            (other) =>
              other.identity.sessionId !== except &&
              other.profile.id === profileId &&
              !ctx.privateWork.has(other.identity.sessionId),
          )
          .map((other) => ({
            id: other.identity.sessionId,
            title: other.profile.displayName,
            status: running().has(other.identity.sessionId)
              ? ("running" as const)
              : ("idle" as const),
            latest:
              ctx.views
                .loadSessionView(other.identity)
                .findLast(
                  (view) =>
                    view.text !== undefined &&
                    (view.status === "completed" || view.status === "stopped"),
                )?.text ?? "",
          })),
      clients: (exceptClientId, profileId) =>
        [...ctx.clientActivity].flatMap(([connectionId, activity]) => {
          const clientId = ctx.clientInstances.get(connectionId);
          const attached =
            activity.sessionId === undefined
              ? ctx.windowOf(connectionId).session
              : [...ctx.sessions.values()].find(
                  (current) => current.identity.sessionId === activity.sessionId,
                );
          if (clientId === undefined || clientId === exceptClientId) return [];
          if (attached === undefined || attached.profile.id !== profileId) return [];
          if (ctx.privateWork.has(attached.identity.sessionId)) return [];
          return [
            {
              id: clientId,
              sessionId: attached.identity.sessionId,
              status: running().has(attached.identity.sessionId)
                ? ("running" as const)
                : ("idle" as const),
              lastActiveMs: activity.lastActiveMs,
            },
          ];
        }),
      retarget: (childRunId, change) => retargetChild(ctx, childRunId, change),
      childAgents: (profileId) => {
        // The run's own profile decides, not whichever session the window has open.
        const enabledFor = profilePluginPackages(
          ctx.profileCatalog.resolve("plugin-list", profileId),
        );
        return (ctx.options.pluginManagement?.list().packages ?? []).some((pkg) => {
          const identity = pkg.binding.manifest.identity;
          return (
            pkg.enabled &&
            identity.id.split("/").at(-1)?.toLowerCase() === "subagents" &&
            enabledFor.some(
              (entry) =>
                entry.origin === identity.origin &&
                entry.packageId === identity.id &&
                entry.enabled,
            )
          );
        });
      },
      stop: (childRunId) => {
        // The cascade the runtime already has: the child, then every run it started.
        const stopped = ctx.childWork.stopChild(childRunId);
        ctx.childWork.stop(childRunId);
        return stopped;
      },
      wake: (sessionId, profileId, by) =>
        wakeSession(ctx, sessionId, profileId, clientOfRun(ctx, by.scope, by.runId)),
    },
    sessions: {
      search: (profileId, request) =>
        ctx.journal.searchSessions(
          { runtimeId: ctx.seed.identity.runtimeId, historyId: ctx.seed.identity.historyId },
          profileId,
          request,
          maskedText,
        ),
      list: (profileId) =>
        [...ctx.sessions.values()]
          .filter(
            ({ profile, identity }) =>
              profile.id === profileId && !ctx.privateWork.has(identity.sessionId),
          )
          .map((current) => ({
            id: current.identity.sessionId,
            title: current.profile.displayName,
            status: running().has(current.identity.sessionId) ? "running" : "idle",
          })),
      transcript: async (id, profileId) => {
        if (ctx.privateWork.has(id)) return undefined;
        const current = session(id, profileId);
        if (current !== undefined) return readTranscript(ctx, current.identity, current.profile.id);
        return storedTranscript(id, profileId);
      },
    },
    history: {
      own: async (sessionId, profileId) => {
        const current = session(sessionId, profileId);
        if (current === undefined) return undefined;
        const { messages, cut } = await readTranscriptPages(
          ctx,
          current.identity,
          current.profile.id,
        );
        return {
          turns: stored(messages),
          earlierCut: cut,
          compactions: ctx.views
            .loadMarkers(current.identity)
            .filter((marker) => marker.profileId === profileId && marker.title === undefined)
            .map(({ replaced, summary }) => ({
              replaced,
              summary: ctx.redactor.text("transcript", summary),
            })),
        };
      },
      list: async (profileId, sessionId) => [
        ...[...ctx.childSnapshots.values()]
          .filter(
            (s) =>
              s.lifecycle === "terminal" &&
              s.child.execution.profileId === profileId &&
              sharesWith(ctx, s.child.execution.runId, sessionId),
          )
          .map((s) => ({
            id: s.child.execution.runId,
            title: s.role.label,
            status: s.outcome ?? "finished",
          })),
        ...(await imports().list())
          .filter((entry) => entry.profileId === profileId)
          .map((entry) => ({
            id: entry.namespace,
            title: `${entry.product} ${entry.source.displayName}`,
            status: "imported",
          })),
      ],
      transcript: async (id, profileId, sessionId) => {
        const child = ctx.childSnapshots.get(id);
        if (child !== undefined) {
          if (
            child.lifecycle !== "terminal" ||
            child.child.execution.profileId !== profileId ||
            !sharesWith(ctx, id, sessionId)
          )
            return undefined;
          return stored(await readTranscript(ctx, child.child.identity, profileId));
        }
        try {
          const { provenance, history } = await imports().read(id);
          return provenance.profileId === profileId ? stored(importedTurns(history)) : undefined;
        } catch {
          // An unknown or damaged import is simply not a transcript.
          return undefined;
        }
      },
    },
    attachments: {
      list: async (sessionId, profileId) => {
        const current = session(sessionId, profileId);
        if (current === undefined) return undefined;
        const messages = await readTranscript(ctx, current.identity, current.profile.id);
        return messages
          .filter((message) => message.role === "user")
          .flatMap((message) => storedAttachments(message.text))
          .map((attachment) =>
            attachment.kind === "file"
              ? { ...attachment, text: ctx.redactor.text("transcript", attachment.text) }
              : attachment,
          );
      },
    },
    helpTools: (run) => [
      ...helpToolsFrom(TOOL_DEFINITIONS),
      ...packageHelpTools(ctx, hostScopeOf(run)),
    ],
    plugins: installed,
    pluginKinds: () => pluginAddresses(ctx),
    settingsChange: settingsChangePort(ctx),
    mcp: mcpAddressPort(ctx),
    replyPerMinute: () => ctx.runTools.addresses.replyPerMinute,
  });
  ctx.runTools.addresses.runtime = runtime;
  ctx.runTools.jobs.onNotice = (notice) => deliverJobNotice(ctx, notice);
  ctx.runTools.jobs.clientOf = (job) => clientOfJob(ctx, job);
  ctx.runTools.jobs.onChange = () => notify(ctx.fanout, "runtime.jobs.changed", {});
}

/**
 * What the person's own address link reads: the connection's current session as a read-only run, so
 * a profile sees only its own sessions. Skills, rules and saved tool results belong to an admitted
 * run, so they are empty here.
 */
export function userAddressRun(ctx: RuntimeContext, connectionId: string): AddressRun {
  const window = ctx.windowOf(connectionId);
  const current = window.session;
  const folder = window.workspace?.directory ?? ctx.workspaceDirectory;
  const admitted = ctx.admitPluginConfig(connectionId, current.profile.id);
  if (admitted.status !== "admitted") throw new AddressError("the profile is not available");
  return {
    sessionKey: todoSessionKey(current.identity),
    sessionId: current.identity.sessionId,
    runId: `client-${connectionId}`,
    profileId: current.profile.id,
    scope: { identity: current.identity, clientId: connectionId, submissionId: randomUUID() },
    profile: admitted.snapshot,
    configRevision: ctx.pluginConfigRevision(connectionId, current.profile.id),
    writes: false,
    sessionSearch: { ...ctx.runTools.addresses.sessionSearch },
    workspaceRoot: folder,
    workspaceReadable: readsWorkspace(ctx.filePolicy, folder),
    settings: [...profileSettings(admitted.snapshot), ...ctx.runTools.addresses.policySettings],
    skills: [],
    rules: async () => undefined,
    outputs: { list: async () => [], read: async () => undefined },
  };
}
