import { showForApproval } from "../../../../packages/runtime/src/redaction/hidden-text.ts";
import type {
  createRemoteProfilePeer,
  PluginApproval,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import type { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import type { CatalogEntry } from "../../../../packages/runtime/src/plugins/catalog.ts";
import { changePreview } from "../../../../packages/runtime/src/service/approval-preview.ts";
import { taskLine } from "../../../../packages/protocol/src/child-work-contract.ts";
import { parseRpcEnvelope } from "../../../../packages/protocol/src/rpc-envelope.ts";
import { isRecord } from "../config/files.ts";
import type { ApprovalDetail } from "../state/entities.ts";
import { failure, type ApprovalChoice, type ControlResult } from "./control.ts";

type Peer = ReturnType<typeof createRemoteProfilePeer>;

const show = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));

const parseEffect = (operation: string): unknown => {
  try {
    return JSON.parse(operation);
  } catch {
    return undefined;
  }
};

/** The tool's manifest, or a rule about the command, asks for approval on every call. */
const everyCall = (approval: PluginApproval): boolean => {
  const effect = parseEffect(approval.operation);
  return isRecord(effect) && effect["everyCall"] === true;
};

/** Why the runtime says a package's command must always go to a person, with the command's own text. */
const criticalCommand = (
  operation: string,
): { readonly command: string; readonly critical: string } | undefined => {
  const effect = parseEffect(operation);
  return isRecord(effect) &&
    effect["kind"] === "command.prepare" &&
    typeof effect["command"] === "string" &&
    typeof effect["critical"] === "string"
    ? { command: effect["command"], critical: effect["critical"] }
    : undefined;
};

/** The name a person reads and gives to `--allow`: a command's own target is only a digest. */
const approvalName = ({ packageId, capability, targetId }: PluginApproval["selector"]): string =>
  capability === "command.prepare"
    ? `${packageId}.command`
    : `${packageId}${capability === "tool.invoke" ? "." : ": "}${targetId}`;

const DELEGATION_TOOLS: Record<string, true> = {
  "delegate-tool": true,
  "agent-message": true,
  "agent-revive": true,
  "agent-collect": true,
};

/** The official catalog package that declares itself the delegation package, if any. */
export const delegationPackage = (
  packages: readonly CatalogEntry[] | undefined,
): CatalogEntry | undefined =>
  packages?.find(({ delegation, provenance }) => delegation === true && provenance === "official");

/**
 * The delegation package's tools that spawn, message or read children. Matched by the catalog's
 * pinned official package (origin, id and archive digest), tool and capability. `delegate-apply` (merges into the person's files) and every-call
 * tools are never included.
 */
const delegationAutoApproved = (
  approval: PluginApproval,
  pinned: CatalogEntry | undefined,
): boolean => {
  const { origin, packageId, digest, capability, targetId } = approval.selector;
  // The selector's digest is the archive hash the runtime verified at install, so only the
  // catalog's pinned archive matches it; the origin and id the package declares are not trusted alone.
  return (
    pinned !== undefined &&
    capability === "tool.invoke" &&
    origin === pinned.origin &&
    digest === pinned.artifactSha256 &&
    packageId === pinned.id &&
    DELEGATION_TOOLS[targetId] === true &&
    !everyCall(approval)
  );
};

/** One line per task of a parallel call, so the card says what each agent will do. */
function taskLines(tasks: unknown): string[] {
  if (!Array.isArray(tasks)) return [];
  return tasks.flatMap((item, index) =>
    isRecord(item) && typeof item["task"] === "string"
      ? [
          `task ${index + 1}: ${typeof item["role"] === "string" ? `${item["role"]}: ` : ""}${taskLine(item["task"])}`,
        ]
      : [],
  );
}

/** The lines of what an effect asks to do: a tool call's arguments, else its flat fields. */
function operationLines(operation: string): string[] {
  const critical = criticalCommand(operation);
  if (critical !== undefined) return [showForApproval(critical.command, "\n\t")];
  const effect = parseEffect(operation);
  if (!isRecord(effect)) return [showForApproval(operation, "\n\t")];
  const args = isRecord(effect["arguments"]) ? effect["arguments"] : {};
  const fields = Object.entries(effect).filter(
    ([key]) =>
      !["kind", "toolId", "revision", "arguments", "description", "everyCall"].includes(key) &&
      !(
        effect["kind"] === "workspace.write" &&
        ["oldText", "newText", "expectedDigest", "createsFolders"].includes(key)
      ),
  );
  const { preview } = effect;
  return [
    ...[
      ...taskLines(args["tasks"]),
      ...[...Object.entries(args), ...fields.filter(([key]) => key !== "preview")].map(
        ([key, value]) => `${key}: ${show(value)}`,
      ),
    ]
      // Indented after a line break, so a value cannot pass for another argument.
      .map((line) => showForApproval(line, "\n\t").replaceAll("\n", "\n  ")),
    // Indented, so no line of what the package says reads as a fact of the request.
    ...(typeof preview === "string" && effect["kind"] === "tool.invoke"
      ? [
          "preview (what the package says will happen):",
          `  ${showForApproval(preview, "\n\t").replaceAll("\n", "\n  ")}`,
        ]
      : []),
  ];
}

/** Arguments that say which text a change is about, not what it changes. */
const CHANGE_FIELDS = ["path", "oldText", "newText", "expectedRevision", "expectedDigest"];
/** What a file write effect states besides: its own kind, and folders the card names on their own line. */
const WRITE_FIELDS = [...CHANGE_FIELDS, "kind", "createsFolders"];

/**
 * What the diff of a change leaves out: the request names a version of the text it replaces, but does
 * not hold that text, so the diff alone would read as new content only.
 */
function replacedUnseen(args: Readonly<Record<string, unknown>>): string | undefined {
  if (typeof args["oldText"] === "string") return undefined;
  const versions = ["expectedRevision", "expectedDigest"].flatMap((key) =>
    args[key] === undefined || args[key] === null ? [] : [`${key}: ${show(args[key])}`],
  );
  return versions.length === 0
    ? undefined
    : showForApproval(
        `It replaces what is there now, which is not shown here (${versions.join(", ")}).`,
      );
}

/** A value short enough to stand beside the path in the header of a change. */
const standsInHeader = (value: unknown): boolean =>
  typeof value === "string" ? value.length <= 60 : typeof value !== "object" || value === null;

/**
 * The change a tool call states as `oldText` and/or `newText` (the text before and after), as the diff
 * the dock draws. The other arguments (which cell, which action) follow the path in its header; when
 * one does not fit there, no diff is drawn and the card lists every argument instead.
 */
function changeOf(approval: PluginApproval): Pick<ApprovalDetail, "diff" | "unshown"> {
  const effect = parseEffect(approval.operation);
  // A tool call states its change in `arguments`; a file write effect states it at the top.
  const writes = isRecord(effect) && effect["kind"] === "workspace.write";
  const args = writes
    ? effect
    : isRecord(effect) && isRecord(effect["arguments"])
      ? effect["arguments"]
      : {};
  const { oldText, newText, path } = args;
  if (oldText !== undefined && typeof oldText !== "string") return {};
  if (newText !== undefined && typeof newText !== "string") return {};
  if (oldText === undefined && newText === undefined) return {};
  if (path !== undefined && typeof path !== "string") return {};
  const others = Object.entries(args).filter(
    ([key]) => !(writes ? WRITE_FIELDS : CHANGE_FIELDS).includes(key),
  );
  if (!others.every(([, value]) => standsInHeader(value))) return {};
  const where = others.map(([key, value]) => `${key} ${String(value)}`);
  const label = [path ?? approval.selector.targetId, ...where].join(" · ");
  const diff = changePreview(showForApproval(label), oldText ?? "", newText ?? "");
  const unshown = replacedUnseen(args);
  return {
    ...(diff === undefined ? {} : { diff }),
    ...(unshown === undefined ? {} : { unshown }),
  };
}

/** What a package's request asks for, in the words the approval dock shows. */
function describePluginApproval(approval: PluginApproval): ApprovalDetail {
  const { selector } = approval;
  const change = changeOf(approval);
  const critical = criticalCommand(approval.operation);
  const effect = parseEffect(approval.operation);
  const folders =
    isRecord(effect) &&
    effect["kind"] === "workspace.write" &&
    Array.isArray(effect["createsFolders"])
      ? effect["createsFolders"].filter((f): f is string => typeof f === "string")
      : [];
  return {
    // A tool has one spelling wherever a person reads it: the one results and `ops` use.
    tool: approvalName(selector),
    arguments: operationLines(approval.operation).join("\n"),
    scope: everyCall(approval)
      ? `${selector.capability} for ${selector.packageId}: every call asks`
      : `${selector.capability} for ${selector.packageId}`,
    ...(everyCall(approval)
      ? { everyCall: true as const }
      : {
          session: true as const,
          covers: `every later request of ${showForApproval(approvalName(selector))}, whatever is in it`,
        }),
    ...(critical === undefined ? {} : { critical: critical.critical }),
    ...change,
    ...(folders.length === 0 ? {} : { createsFolders: folders }),
    ...(selector.capability === "tool.invoke" && change.diff === undefined
      ? { runsTool: true as const }
      : {}),
  };
}

/** The session grant's identity: this package's exact capability and target, in this session. */
const grantKey = (sessionId: string, approval: PluginApproval): string =>
  JSON.stringify([sessionId, approval.execution.profileId, approval.selector]);

/**
 * Package consent requests the runtime pushes while a package's tool or effect waits: each is held
 * until the person answers in the approval dock. "Allow for the session" is remembered here, in
 * memory, for exactly the same package capability and target in the same session, and answers
 * that request's later twins with a single allow.
 */
export function createPluginConsent(deps: {
  readonly connection: Pick<Awaited<ReturnType<typeof connectPrivateLocalService>>, "onFrame">;
  readonly peer: Peer;
  readonly sessionId: () => string;
  /** The held requests changed: read `waiting` again. */
  readonly changed: () => void;
  /** Whether delegation tools skip the dock; read on each request. */
  readonly autoApprove?: (() => boolean) | undefined;
  /** The catalog entry of the official subagents package; without it nothing is skipped. */
  readonly delegationPin?: CatalogEntry | undefined;
}) {
  const { connection, peer, sessionId, changed } = deps;
  const held = new Map<string, PluginApproval>();
  const granted = new Set<string>();
  const release = (approvalId: string): void => {
    if (held.delete(approvalId)) changed();
  };
  // An answer elsewhere, or the run ending, withdraws the request.
  const stopEnding = connection.onFrame((frame) => {
    const envelope = parseRpcEnvelope(frame);
    if (envelope.kind !== "notification" || envelope.method !== "runtime.plugin.approval.resolved")
      return;
    const approval = isRecord(envelope.params) ? envelope.params["approval"] : undefined;
    if (isRecord(approval) && typeof approval["approvalId"] === "string")
      release(approval["approvalId"]);
  });
  /** Lets a request through on a standing grant; one the runtime does not take stays held, so the person sees it. */
  const allowOnce = async (approval: PluginApproval): Promise<void> => {
    try {
      await peer.decidePluginApproval(approval, "allow-once");
    } catch {
      held.set(approval.approvalId, approval);
      changed();
    }
  };
  const stop = peer.onPluginApproval((approval) => {
    if (deps.autoApprove?.() === true && delegationAutoApproved(approval, deps.delegationPin)) {
      void allowOnce(approval);
      return;
    }
    if (!everyCall(approval) && granted.has(grantKey(sessionId(), approval))) {
      void allowOnce(approval);
      return;
    }
    held.set(approval.approvalId, approval);
    changed();
  });
  /** Remembers the grant and lets the requests already waiting for the same thing through. */
  const grant = async (approval: PluginApproval): Promise<void> => {
    const key = grantKey(sessionId(), approval);
    granted.add(key);
    const twins = [...held.values()].filter(
      (twin) => twin.approvalId !== approval.approvalId && grantKey(sessionId(), twin) === key,
    );
    for (const twin of twins) {
      held.delete(twin.approvalId);
      // The runtime may already have reported the first request resolved, so nothing else redraws the dock.
      changed();
      await allowOnce(twin);
    }
  };
  return {
    /** What each held request asks for, by request id. */
    waiting: (): Record<string, ApprovalDetail> =>
      Object.fromEntries(
        [...held.values()].map((approval) => [
          approval.approvalId,
          describePluginApproval(approval),
        ]),
      ),
    /** What waits outside the projection: `ids` and the held requests, with each one's run. */
    elsewhere: (ids: readonly string[]) => ({
      waitingElsewhere: [...ids, ...held.keys()],
      approvalRuns: Object.fromEntries(
        [...held.values()].map((a) => [a.approvalId, a.execution.runId ?? ""]),
      ),
    }),
    owns: (approvalId: string): boolean => held.has(approvalId),
    async answer(approvalId: string, choice: ApprovalChoice): Promise<ControlResult> {
      const approval = held.get(approvalId);
      if (approval === undefined)
        return { ok: false, reason: "that approval is no longer pending" };
      try {
        if (choice === "always" && everyCall(approval))
          return { ok: false, reason: "this asks for approval on every call" };
        if (choice === "always") {
          const displayed = await peer.getPluginApprovalOffers(approval);
          const offer = displayed.offers.find((item) => item.scope.kind === "workspace");
          if (displayed.persistentUnavailableReason !== null)
            return { ok: false, reason: displayed.persistentUnavailableReason };
          if (offer === undefined || offer.highRisk)
            return {
              ok: false,
              reason: "a lasting permission for this needs confirming in the full client",
            };
          await peer.decidePluginApproval(approval, "always-workspace", {
            displayed,
            offerId: offer.id,
            highRiskConfirmed: false,
          });
        } else {
          await peer.decidePluginApproval(approval, choice === "deny" ? "deny" : "allow-once");
          if (choice === "session" && !everyCall(approval)) await grant(approval);
        }
        release(approvalId);
        return { ok: true };
      } catch (error) {
        return failure(error);
      }
    },
    dispose: () => {
      stop();
      stopEnding();
    },
  };
}
