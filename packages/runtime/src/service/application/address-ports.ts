import { randomUUID } from "node:crypto";
import {
  MAX_ACTIVITY_TEXT,
  SETTING_CHANGE_CHOICES,
} from "../../../../protocol/src/event-contract.ts";
import type { McpContextEntry } from "../../../../protocol/src/mcp-context.ts";
import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import type { McpReadResult, McpPort, McpResourceContent } from "../../addresses/kinds-mcp.ts";
import type { SettingsChangePort } from "../../addresses/kinds-settings.ts";
import { AddressError, type AddressRun } from "../../addresses/types.ts";
import { authorizeMcpContext, type McpContextConsentTarget } from "../../mcp/context-consent.ts";
import type { SelectedMcpContext } from "../../mcp/context-operation.ts";
import type { AskArguments } from "../../tools/ask.ts";
import type { RuntimeContext } from "./context.ts";

/** An unanswered prompt counts as a refusal after this long. */
const PROMPT_SECONDS = 600;
const MAX_PAGES = 64;
const MAX_LISTINGS = 8;

/** Puts one question to the person of an attended run, as the host's own words; undefined when nobody can be asked. */
function askPerson(
  ctx: RuntimeContext,
  run: AddressRun,
  callId: string,
  args: AskArguments,
  extra: { readonly origin?: { readonly id: string; readonly origin: string } },
  change?: { readonly key: string; readonly value: string },
) {
  const { runTools } = ctx;
  const sink = runTools.sinkFor(run.scope);
  if (run.attended !== true || sink === undefined || !runTools.asks.attached()) return undefined;
  // A client drops a longer question, and the run would wait for an answer nobody can give.
  if (args.question.length > MAX_ACTIVITY_TEXT)
    throw new AddressError(
      `this is too long to show to the user in one question (at most ${MAX_ACTIVITY_TEXT} characters), so they were not asked`,
    );
  const signal = ctx.activeTurns.get(run.scope.submissionId)?.controller.signal;
  return runTools.asks.ask({
    sink,
    scope: run.scope,
    callId,
    args,
    ...(signal === undefined ? {} : { signal }),
    ...extra,
    ...(change === undefined ? {} : { change }),
  });
}

/** The approval card for one proposed setting change; the client applies it and answers with the person's choice. */
export function settingsChangePort(ctx: RuntimeContext): SettingsChangePort {
  return {
    maxValueChars: () => ctx.runTools.addresses.settingMaxValueChars,
    async request(run, change, offer) {
      const choices = SETTING_CHANGE_CHOICES;
      const pending = askPerson(
        ctx,
        run,
        `setting-${randomUUID()}`,
        {
          question: `Change the setting ${change.key} to ${change.value}?`,
          mode: "single",
          options: [
            { label: choices.decline, description: null },
            ...(offer.session
              ? [
                  {
                    label: choices.session,
                    description:
                      "Back to normal when SyPi restarts; it applies to every session in this window.",
                  },
                ]
              : []),
            ...(offer.save
              ? [{ label: choices.save, description: "Kept in your settings file." }]
              : []),
          ],
          recommended: [choices.decline],
          timeoutSeconds: ctx.runTools.addresses.settingApprovalSeconds,
        },
        {},
        change,
      );
      if (pending === undefined)
        throw new AddressError("no interactive client is attached to approve the change");
      const answer = await pending;
      if (answer === "cancelled") throw new AddressError("the run stopped before the user decided");
      const choice = answer.outcome === "answered" ? answer.selected[0] : undefined;
      if (choice === choices.session) return { outcome: "session" };
      if (choice === choices.save) return { outcome: "saved" };
      if (answer.outcome === "timed-out") return { outcome: "unanswered" };
      return {
        outcome: "declined",
        reason: answer.text ?? (answer.outcome === "answered" ? "not applied" : "no answer"),
      };
    },
  };
}

const textOf = (value: ControlValue | undefined): string | undefined =>
  typeof value === "string" ? value : undefined;

/** The `contents` of a validated `resources/read` result. */
function contentsOf(value: ControlObject): readonly McpResourceContent[] {
  const contents = Array.isArray(value["contents"]) ? value["contents"] : [];
  return contents.flatMap((part): McpResourceContent[] => {
    if (part === null || typeof part !== "object" || Array.isArray(part)) return [];
    const uri = textOf(part["uri"]);
    if (uri === undefined) return [];
    const mimeType = textOf(part["mimeType"]);
    const text = textOf(part["text"]);
    const blob = textOf(part["blob"]);
    return [
      {
        uri,
        ...(mimeType === undefined ? {} : { mimeType }),
        ...(text === undefined ? {} : { text }),
        ...(blob === undefined ? {} : { blob }),
      },
    ];
  });
}

/** `title name  mime` of an advertised resource, whichever parts it has. */
function resourceDetail(entry: McpContextEntry): string {
  const { title, name, mimeType } = entry.descriptor;
  const label = [title, name].find((part) => typeof part === "string" && part !== "");
  return [typeof label === "string" ? label : "", typeof mimeType === "string" ? mimeType : ""]
    .filter((part) => part !== "")
    .join("  ");
}

/** MCP resources of the run's profile; each read asks for consent the way an MCP tool call does. */
export function mcpAddressPort(ctx: RuntimeContext): McpPort {
  type Listing = { readonly entries: readonly McpContextEntry[]; readonly truncated: boolean };
  // One run's reads reuse a server's listing instead of paging the whole list again; a run holds
  // at most MAX_LISTINGS servers' listings, and any stale or missing entry is listed afresh.
  const listings = new WeakMap<AddressRun, Map<string, Listing>>();
  // The run's folder's connections; a run admitted before folders were recorded ran in the launch one.
  const connectionsOf = (run: AddressRun) =>
    ctx.folderMcp.get(run.workspaceIdentity ?? ctx.launchWorkspace.identity);
  const mcpOf = (run: AddressRun) => {
    const connections = connectionsOf(run);
    if (connections === undefined) throw new Error("this run's folder is not open in this runtime");
    return connections;
  };
  const resourceEntries = async (run: AddressRun, serverId: string): Promise<Listing> => {
    const found: McpContextEntry[] = [];
    let page = await mcpOf(run).pageContexts(run.profileId, serverId);
    for (let pages = 1; ; pages++) {
      found.push(...page.entries.filter((entry) => entry.family === "resources"));
      if (page.nextCursor === undefined) break;
      if (pages >= MAX_PAGES) return remember(run, serverId, { entries: found, truncated: true });
      page = await mcpOf(run).pageContexts(run.profileId, serverId, page.nextCursor);
    }
    return remember(run, serverId, { entries: found, truncated: false });
  };
  const remember = (run: AddressRun, serverId: string, listed: Listing): Listing => {
    const held = listings.get(run) ?? new Map<string, Listing>();
    held.delete(serverId);
    if (held.size >= MAX_LISTINGS) held.delete(held.keys().next().value as string);
    held.set(serverId, listed);
    listings.set(run, held);
    return listed;
  };
  /** The advertised resource `uri`, from this run's held listing when it has one that still selects. */
  const select = async (
    run: AddressRun,
    serverId: string,
    uri: string,
  ): Promise<SelectedMcpContext | McpReadResult> => {
    for (let held = listings.get(run)?.get(serverId); ; held = undefined) {
      try {
        const listed = held ?? (await resourceEntries(run, serverId));
        const entry = listed.entries.find((candidate) => candidate.target === uri);
        if (entry !== undefined)
          return mcpOf(run).selectContext(run.profileId, serverId, entry.reference);
        if (held === undefined)
          return {
            status: "unavailable",
            reason: listed.truncated
              ? "listing truncated: the server has more resources than SyPi lists, so this one was not found"
              : "the server does not advertise that resource",
          };
      } catch {
        if (held === undefined)
          return { status: "unavailable", reason: "the server is busy or changed; try again" };
      }
    }
  };
  const consent =
    (run: AddressRun, serverId: string) => async (target: McpContextConsentTarget) => {
      const pending = askPerson(
        ctx,
        run,
        `mcp-${target.approvalId}`,
        {
          question: `Allow the agent to read the resource ${target.target.target} from this MCP server? Only this one read.`,
          mode: "single",
          options: [
            { label: "Deny", description: null },
            { label: "Allow", description: "This read only." },
          ],
          recommended: ["Deny"],
          timeoutSeconds: PROMPT_SECONDS,
        },
        { origin: { id: serverId, origin: "MCP server" } },
      );
      if (pending === undefined) return false;
      const answer = await pending;
      return (
        answer !== "cancelled" && answer.outcome === "answered" && answer.selected[0] === "Allow"
      );
    };
  return {
    servers: (run) =>
      Object.keys(connectionsOf(run)?.references(run.profileId) ?? {})
        .filter((name) => name.startsWith("mcp:"))
        .map((name) => name.slice(4)),
    async resources(run, serverId) {
      try {
        const { entries, truncated } = await resourceEntries(run, serverId);
        return {
          resources: entries.map((entry) => ({
            uri: entry.target,
            detail: resourceDetail(entry),
          })),
          truncated,
        };
      } catch {
        throw new AddressError(`@mcp/${serverId}: the server is busy or changed; try again`);
      }
    },
    async read(run, serverId, uri): Promise<McpReadResult> {
      const granted = run.consent;
      if (granted === undefined)
        return { status: "denied", reason: "this run cannot ask for the server's consent" };
      const selected = await select(run, serverId, uri);
      if ("status" in selected) return selected;
      const signal = ctx.activeTurns.get(run.scope.submissionId)?.controller.signal;
      const authorization = await authorizeMcpContext({
        operationId: randomUUID(),
        execution: granted.execution,
        serverId,
        entry: selected.entry,
        arguments: {},
        authority: granted.authority,
        grants: granted.grants,
        request: consent(run, serverId),
        isCurrent: () => selected.current(),
        ...(signal === undefined ? {} : { signal }),
      });
      if (authorization === undefined || !authorization.current())
        return {
          status: "denied",
          reason:
            run.attended === true
              ? "the user did not allow it"
              : "no interactive client can give the server's consent",
        };
      const result = await selected.invoke({
        arguments: authorization.arguments,
        authorizeInvocation: () => authorization.current(),
        ...(signal === undefined ? {} : { signal }),
      });
      if (result.status === "completed")
        return { status: "completed", contents: contentsOf(result.value) };
      return result.status === "denied"
        ? { status: "denied", reason: "the server's consent no longer holds" }
        : { status: "unavailable", reason: "the server's answer is unknown" };
    },
  };
}
