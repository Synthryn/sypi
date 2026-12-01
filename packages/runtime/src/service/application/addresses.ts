import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { todoSessionKey } from "../../tools/todo.ts";
import { fileURLToPath } from "node:url";
import { META_KIND_NAMES } from "../../../../protocol/src/meta-address.ts";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import type { ContributionRecord } from "../../../../protocol/src/plugin-contribution-snapshot.ts";
import type { PluginHostJson } from "../../../../protocol/src/plugin-host-contract.ts";
import type { AddressRuntime, PluginAddressPort } from "../../addresses/runtime.ts";
import { createAddressRuntime } from "../../addresses/index.ts";
import type { PluginInfo } from "../../addresses/kinds-info.ts";
import { MAX_SUMMARY_LENGTH } from "../../addresses/spec.ts";
import { createArtifactStore } from "../../addresses/kinds-runtime.ts";
import { AgentInbox, type TranscriptTurn } from "../../addresses/kinds-session.ts";
import { AddressError, lineRange, type AddressRun } from "../../addresses/types.ts";
import type { CommandOwner } from "../../plugins/dispatch.ts";
import { profileSettings } from "../../addresses/run.ts";
import { openPrivateSubdirectory } from "../../storage/private-files.ts";
import type { HistoryPart, HistoryPosition } from "../../sessions/history-page.ts";
import { controlValue, isRecord } from "./rpc-frames.ts";
import type { RuntimeContext } from "./context.ts";

const MAX_HISTORY_PAGES = 64;
/** The namespace a package's kind takes: its id without a scope, as a lowercase name. */
const NAMESPACE = /^[a-z][a-z0-9-]{0,31}$/u;

/** The bundled docs: next to the sources, or one level further up in a published package. */
function docsDirectory(): string | undefined {
  return ["../../../../../docs", "../../../../../../docs"]
    .map((relative) => fileURLToPath(new URL(relative, import.meta.url)))
    .find((path) => existsSync(path));
}

/** Oldest-first messages of a session; a message the journal pages in chunks is joined again. */
async function readTranscript(
  ctx: RuntimeContext,
  identity: EventHistoryIdentity,
  profileId: string,
): Promise<readonly TranscriptTurn[]> {
  const pages: (readonly HistoryPart[])[] = [];
  let before: HistoryPosition | null = null;
  for (let index = 0; index < MAX_HISTORY_PAGES; index++) {
    const page = await ctx.journal.pageConversationHistory(identity, profileId, before, 8);
    pages.unshift(page.entries);
    if (page.before === null) break;
    before = page.before;
  }
  const messages: { id: string; role: "user" | "assistant"; text: string }[] = [];
  for (const part of pages.flat()) {
    const last = messages.at(-1);
    if (last?.id === part.messageId) last.text += part.content;
    else messages.push({ id: part.messageId, role: part.kind, text: part.content });
  }
  return messages;
}

/** Packages' `@<package>/...` kinds: a read-only tool contribution named `address` of each live package. */
export function pluginAddresses(ctx: RuntimeContext): PluginAddressPort | undefined {
  const route = ctx.options.pluginRoute;
  if (route === undefined) return undefined;
  const declared = (profileId: string) => {
    const found = new Map<string, ContributionRecord>();
    const records = route.dispatcher
      .discover(profileId)
      .toSorted((a, b) => a.key.packageId.localeCompare(b.key.packageId));
    for (const record of records) {
      const { descriptor } = record;
      if (
        descriptor.kind !== "tool" ||
        descriptor.contributionId !== "address" ||
        descriptor.consent.readOnly !== true
      )
        continue;
      const name = record.key.packageId.split("/").at(-1)?.toLowerCase() ?? "";
      // A core kind and the first package to take a name keep it; no package can shadow either.
      if (NAMESPACE.test(name) && !found.has(name) && !META_KIND_NAMES.includes(name))
        found.set(name, record);
    }
    return found;
  };
  return {
    kinds: (run) => [...declared(run.profileId).keys()],
    summary(run, kind) {
      const text = declared(run.profileId).get(kind)?.descriptor;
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
    async read(run, kind, address) {
      const record = declared(run.profileId).get(kind);
      if (record === undefined) throw new AddressError(`@${kind}: that package is not enabled`);
      const owner: CommandOwner = {
        identity: run.scope.identity,
        profileId: run.profileId,
        configRevision: run.configRevision,
        submissionId: run.scope.submissionId,
        clientId: run.scope.clientId,
        admittedConfig: controlValue(run.profile) as PluginHostJson,
        permissionCeiling: route.permissions(run.profile.profile),
      };
      const result = await route.dispatcher.invokeTool(
        { registrationId: record.registrationId, expectedRevision: record.revision },
        { path: address.path.join("/"), query: new URLSearchParams(address.query).toString() },
        owner,
        run.runId,
        run.signal,
      );
      const output = result.output;
      if (result.status !== "completed" || !isRecord(output) || typeof output["text"] !== "string")
        throw new AddressError(`@${kind}: the package gave no text (${result.status})`);
      return lineRange(output["text"], address.range);
    },
  };
}

/** Points `@kind/...` at the stores this runtime holds; every read goes through the ports below at call time. */
export function installAddresses(ctx: RuntimeContext): void {
  const installed = (): readonly PluginInfo[] =>
    ctx.installedForProfile().packages.map((pkg) => {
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
  const runtime: AddressRuntime = createAddressRuntime({
    jobs: ctx.runTools.jobs,
    artifacts: createArtifactStore(() =>
      openPrivateSubdirectory(ctx.stateDirectory, ctx.workspaceDirectory, "address-out"),
    ),
    docsDirectory: docsDirectory(),
    inbox: new AgentInbox(),
    agents: {
      children: (sessionId) =>
        [...ctx.childSnapshots.values()].filter(
          (snapshot) => snapshot.parent.identity.sessionId === sessionId,
        ),
      peers: (except, profileId) =>
        [...ctx.sessions.values()]
          .filter((other) => other.identity.sessionId !== except && other.profile.id === profileId)
          .map((other) => ({
            id: other.identity.sessionId,
            title: other.profile.displayName,
            status: running().has(other.identity.sessionId)
              ? ("running" as const)
              : ("idle" as const),
            latest:
              ctx.views.loadSessionView(other.identity).findLast((view) => view.text !== undefined)
                ?.text ?? "",
          })),
    },
    sessions: {
      list: (profileId) =>
        [...ctx.sessions.values()]
          .filter((current) => current.profile.id === profileId)
          .map((current) => ({
            id: current.identity.sessionId,
            title: current.profile.displayName,
            status: running().has(current.identity.sessionId) ? "running" : "idle",
          })),
      transcript: async (id, profileId) => {
        const current = session(id, profileId);
        return current === undefined
          ? undefined
          : readTranscript(ctx, current.identity, current.profile.id);
      },
    },
    plugins: installed,
    pluginKinds: () => pluginAddresses(ctx),
  });
  ctx.runTools.addresses.runtime = runtime;
}

/**
 * What the person's own address link reads: the connection's current session as a read-only run, so
 * a profile sees only its own sessions. Skills, rules and saved tool results belong to an admitted
 * run, so they are empty here.
 */
export function userAddressRun(ctx: RuntimeContext, connectionId: string): AddressRun {
  const current = ctx.session;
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
    workspaceRoot: ctx.workspaceDirectory,
    workspaceReadable: ctx.filePolicy.grants.some(
      (grant) =>
        grant.operations.includes("read") &&
        (ctx.workspaceDirectory === grant.directory ||
          ctx.workspaceDirectory.startsWith(`${grant.directory}/`)),
    ),
    settings: [...profileSettings(admitted.snapshot), ...ctx.runTools.addresses.policySettings],
    skills: [],
    rules: async () => undefined,
    outputs: { list: async () => [], read: async () => undefined },
  };
}
