import type { RuntimeEvent } from "./application/private-rules.ts";
import { createHash, randomUUID } from "node:crypto";
import { relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  matchesGrant,
  readsDataOnly,
  validateGrantSelector,
  type AuthoritySnapshot,
  type ConsentChoice,
  type ConsentOffer,
  type ConsentReceipt,
  type GrantScope,
  type GrantRecord,
  type GrantSelector,
  type GrantStore,
  type GrantOperation,
} from "../permissions/grants.ts";
import { approvalDisplayAction, type CommandAction } from "../commands/command-review.ts";
import { namesInterpreter } from "../commands/compound-command.ts";

export type Starter = "General" | "Review" | "Planning";
/** What each starter's selectors put at risk, in the words the consent screen shows. */
const STARTER_RISK: Record<Starter, string> = {
  General:
    "Reads disclose workspace data; edits create, replace and change files in src/. No command, network, MCP or plugin permissions.",
  Review: "Reads disclose workspace data. No edit, command, network, MCP or plugin permissions.",
  Planning: "None: every read, edit and command asks first.",
};
export interface StarterOffer {
  id: string;
  profileId: string;
  starter: Starter;
  workspaceId: string;
  incarnation: string;
  epoch: number;
  selectors: GrantSelector[];
  risk: string;
}
export type GrantDecision = "deny" | "allow-once" | "always-workspace" | "always-all";
export interface SelectorOffer {
  id: string;
  selector: GrantSelector;
  scope: GrantScope;
  risk: string;
  highRisk: boolean;
}
export interface ApprovalOffers {
  approvalId: string;
  profileId: string;
  workspaceId: string;
  incarnation: string;
  epoch: number;
  revision: string;
  defaultOfferId: string;
  offers: SelectorOffer[];
  persistentUnavailableReason: string | null;
}
interface GrantDecisionReply {
  decision: GrantDecision;
  offerId: string;
  expectedEpoch: number;
  revision: string;
  highRiskConfirmed: boolean;
}
export interface GrantDecisionReceipt {
  approvalId: string;
  decision: GrantDecision;
  offerId: string;
  revision: string;
  receipt: ConsentReceipt;
}
export interface ApprovalConsentTarget {
  approvalId: string;
  target: unknown;
  execution: {
    profileId: string;
    runId: string | null;
    generation: string;
    configRevision: string;
  };
  selectors: GrantSelector[];
  persistentUnavailableReason?: string;
  networkDestination?: string;
  operationId?: string;
  refreshOwner?: Pick<ApprovalConsentTarget, "execution" | "operationId">;
}

const hash = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pickBound = (target: object) => {
  const { approvalBinding, binding, grantId } = target as Record<string, unknown>;
  return { approvalBinding, binding, grantId };
};
const originalClaimKey = (
  execution: ApprovalConsentTarget["execution"],
  consentId: string,
): string =>
  hash([
    execution.profileId,
    execution.runId,
    execution.generation,
    execution.configRevision,
    consentId,
  ]);
const choices: Record<GrantDecision, ConsentChoice> = {
  deny: "deny",
  "allow-once": "once",
  "always-workspace": "workspace",
  "always-all": "all-workspaces",
};
export function fileConsentSelectors(
  operation: "read" | "edit" | "create" | "replace",
  path: string,
): GrantSelector[] {
  return [
    {
      family: "file",
      operations: [operation === "read" ? "read" : operation === "edit" ? "edit" : "write"],
      resource: { kind: "exact", path },
    },
  ];
}
export function commandConsentSelectors(
  action: CommandAction,
  workspaceRoot: string,
): GrantSelector[] {
  const display = approvalDisplayAction(action);
  if (display["redacted"] || display["truncated"]) {
    return [
      {
        family: "command",
        executable: action.executable,
        cwd: { kind: "exact", path: relative(workspaceRoot, action.cwd) || "." },
        environmentDigest: hash(action.environment),
        mode: "exact",
        argv: Array.isArray(display["argv"]) ? display["argv"].map(String) : [],
      },
    ];
  }
  const cwd = relative(workspaceRoot, action.cwd).split("\\").join("/") || ".";
  const base = {
    family: "command" as const,
    executable: action.executable,
    cwd: { kind: "exact" as const, path: cwd },
    environmentDigest: hash(
      Object.entries(action.environment).toSorted(([a], [b]) => a.localeCompare(b)),
    ),
  };
  const selectors: GrantSelector[] = [{ ...base, mode: "exact", argv: [...action.argv] }];
  // Shell/interpreter payloads remain opaque, and a program that writes takes no widened path.
  if (
    readsDataOnly(action.executable) &&
    !namesInterpreter(action.executable, action.argv) &&
    !action.argv.some((arg) => ["-c", "-e", "--eval", "--command"].includes(arg))
  ) {
    for (const [index, arg] of action.argv.entries()) {
      if (
        !arg.includes("/") ||
        arg.startsWith("-") ||
        arg.startsWith("/") ||
        arg
          .split("/")
          .some((part) => !part || part === "." || part === ".." || /[*?\\:[\]{}]/u.test(part))
      )
        continue;
      const pattern = `${arg.slice(0, arg.lastIndexOf("/"))}/*`;
      selectors.push({
        ...base,
        mode: "positions",
        argv: action.argv.map((value, position) =>
          position === index
            ? { kind: "workspace-path", pattern: { kind: "glob", path: pattern } }
            : { kind: "literal", value },
        ),
      });
    }
  }
  selectors.push({ ...base, mode: "program-in-folder" });
  for (const selector of selectors)
    validateGrantSelector(selector, { kind: "workspace", workspaceId: "validation" });
  return selectors;
}

/** Selectors and the persistence limit offered for a command approval. */
export function commandApprovalConsent(
  action: CommandAction,
  displayed: Readonly<Record<string, unknown>>,
  workspaceRoot: string,
  isolatedRoot?: string,
): Pick<ApprovalConsentTarget, "selectors" | "persistentUnavailableReason"> {
  // An isolated agent's copy is its own root; names relative to the workspace would escape it.
  const selectors = commandConsentSelectors(action, isolatedRoot ?? workspaceRoot);
  if (isolatedRoot !== undefined)
    return { selectors, persistentUnavailableReason: "An isolated agent's commands always ask." };
  return displayed["redacted"] || displayed["truncated"]
    ? {
        selectors,
        persistentUnavailableReason:
          "Persistent consent is unavailable for redacted or truncated command arguments.",
      }
    : { selectors };
}

export interface GrantClaim {
  readonly id: string;
  readonly current: () => boolean;
  /** Nothing was revoked since; unlike `current`, a permission saved meanwhile does not end it. */
  readonly unrevoked: () => boolean;
  readonly revalidate: (
    execution: ApprovalConsentTarget["execution"],
    operationId: string,
  ) => Promise<boolean>;
}
export interface GrantEnforcement {
  /** Set on the view a pre-approved unattended run gets: it never asks a person. */
  readonly unattended?: true;
  capture(profileId: string): Promise<AuthoritySnapshot>;
  current(profileId: string, snapshot: AuthoritySnapshot): boolean;
  snapshotClaim(profileId: string, snapshot: AuthoritySnapshot): GrantClaim;
  match(
    profileId: string,
    snapshot: AuthoritySnapshot,
    operation: GrantOperation,
    /** Only these grants count. */
    only?: ReadonlySet<string>,
  ): GrantClaim | undefined;
  approved(
    profileId: string,
    snapshot: AuthoritySnapshot,
    approvalId: string,
    execution: ApprovalConsentTarget["execution"],
    binding: string,
  ): Promise<GrantClaim | undefined>;
  retained(
    execution: ApprovalConsentTarget["execution"],
    consentId: string,
    operation: GrantOperation,
  ): Promise<GrantClaim | undefined>;
}

export interface GrantService {
  offers(target: ApprovalConsentTarget): Promise<ApprovalOffers>;
  decide(
    approvalId: string,
    target: unknown,
    reply: GrantDecisionReply,
    isPending: () => boolean,
  ): Promise<GrantDecisionReceipt>;
  read(profileId: string): Promise<AuthoritySnapshot>;
  revoke(input: Parameters<GrantStore["revoke"]>[0]): Promise<AuthoritySnapshot>;
  starterOffer(profileId: string, starter: Starter): Promise<StarterOffer>;
  confirmStarter(offer: StarterOffer): Promise<AuthoritySnapshot>;
  readonly enforcement: GrantEnforcement;
  /** The same grants, fences and approvals, matched and offered for another folder. */
  forWorkspace(workspaceId: string, legacyProfileId: string): GrantService;
}

/** Trusted adapters supply original admitted identity; clients may only select issued ids. */
export function createGrantService(options: {
  store: GrantStore;
  workspaceId: string;
  notify(method: RuntimeEvent, value: unknown): void;
  legacyProfileId?: string;
  /**
   * Called before the revoke is written: denies what waits in the profile. The revoke is answered
   * once this resolves; it must not reject.
   */
  fence?(profileId: string, family: GrantRecord["family"]): Promise<void>;
}): GrantService {
  const fenced = new Set<string>();
  const live = new Map<string, AuthoritySnapshot>();
  const fences = new Map<string, number>();
  const claimed = new Set<string>();
  const originalClaims = new Map<string, GrantClaim>();
  const capture = async (profileId: string): Promise<AuthoritySnapshot> => {
    if (fenced.has(profileId)) throw new Error("authority reconciliation required");
    const version = fences.get(profileId) ?? 0;
    const snapshot = await options.store.read(profileId);
    if (fenced.has(profileId) || version !== (fences.get(profileId) ?? 0))
      throw new Error("authority changed during capture");
    const known = live.get(profileId);
    if (known && (known.incarnation !== snapshot.incarnation || known.epoch > snapshot.epoch))
      throw new Error("authority snapshot is stale");
    live.set(profileId, snapshot);
    return structuredClone(snapshot);
  };
  /** Nothing about authority changed since: what a claim on one effect rests on. */
  const unchanged = (
    profileId: string,
    snapshot: Pick<AuthoritySnapshot, "incarnation" | "epoch">,
  ): boolean => {
    const now = live.get(profileId);
    return (
      !fenced.has(profileId) &&
      now?.incarnation === snapshot.incarnation &&
      now.epoch === snapshot.epoch
    );
  };
  /**
   * What a turn's permissions rest on: nothing was revoked since. A grant adds one epoch and one
   * record, a revocation only an epoch, so saving "Always allow" keeps them.
   */
  const current = (profileId: string, snapshot: AuthoritySnapshot): boolean => {
    const now = live.get(profileId);
    return (
      !fenced.has(profileId) &&
      now?.incarnation === snapshot.incarnation &&
      now.epoch >= snapshot.epoch &&
      now.epoch - now.grants.length === snapshot.epoch - snapshot.grants.length
    );
  };
  const starters = new Map<string, StarterOffer>();
  const pending = new Map<
    string,
    {
      target: ApprovalConsentTarget;
      displayed: ApprovalOffers;
      receipts: Map<string, ConsentOffer>;
    }
  >();
  // What a replay or a later claim needs; the decided target (a whole replacement text) is not kept.
  const resolved = new Map<
    string,
    {
      reply: GrantDecisionReply;
      result: GrantDecisionReceipt;
      targetDigest: string;
      bound: { approvalBinding?: unknown; binding?: unknown; grantId?: unknown };
      offered: { digest: string; displayed: ApprovalOffers };
      owner: Pick<ApprovalConsentTarget, "execution" | "operationId">;
    }
  >();
  const makeClaim = (id: string, profileId: string, authority: AuthoritySnapshot): GrantClaim => {
    let snapshot = authority;
    const fence = fences.get(profileId) ?? 0;
    return {
      id,
      current: () => unchanged(profileId, snapshot),
      unrevoked: () => current(profileId, authority),
      async revalidate(execution, operationId) {
        if (execution.profileId !== profileId || fenced.has(profileId)) return false;
        const fresh = await capture(profileId);
        if (fence !== (fences.get(profileId) ?? 0) || fresh.incarnation !== snapshot.incarnation)
          return false;
        let epoch = snapshot.epoch;
        // Only this invocation's consecutive persistent grants may advance its parent claim.
        while (epoch < fresh.epoch) {
          let nextEpoch: number | undefined;
          for (const { owner, result } of resolved.values()) {
            const { receipt } = result;
            if (
              owner.operationId === operationId &&
              isDeepStrictEqual(owner.execution, execution) &&
              receipt.offer.profileId === profileId &&
              receipt.offer.incarnation === snapshot.incarnation &&
              receipt.offer.expectedEpoch === epoch &&
              receipt.epoch === epoch + 1 &&
              (receipt.choice === "workspace" || receipt.choice === "all-workspaces")
            ) {
              nextEpoch = receipt.epoch;
              break;
            }
          }
          if (nextEpoch === undefined) return false;
          epoch = nextEpoch;
        }
        if (!unchanged(profileId, fresh)) return false;
        snapshot = fresh;
        return true;
      },
    };
  };
  const view = (workspaceId: string, legacyProfileId: string | undefined): GrantService => ({
    forWorkspace: view,
    async starterOffer(profileId, starter) {
      const authority = await capture(profileId);
      const selectors: GrantSelector[] =
        starter === "Planning"
          ? []
          : [
              { family: "file", operations: ["read"], resource: { kind: "glob", path: "**" } },
              ...(starter === "General"
                ? [
                    {
                      family: "file" as const,
                      operations: ["write", "edit"] as ("write" | "edit")[],
                      resource: { kind: "glob" as const, path: "src/**" },
                    },
                  ]
                : []),
            ];
      const offer: StarterOffer = {
        id: randomUUID(),
        profileId,
        starter,
        workspaceId,
        incarnation: authority.incarnation,
        epoch: authority.epoch,
        selectors,
        risk: STARTER_RISK[starter],
      };
      starters.set(offer.id, structuredClone(offer));
      return offer;
    },
    async confirmStarter(offer) {
      if (!isDeepStrictEqual(starters.get(offer.id), offer) || !unchanged(offer.profileId, offer))
        throw new Error("stale or forged starter offer");
      const offers: ConsentOffer[] = offer.selectors.map((selector) => ({
        approvalId: randomUUID(),
        consentId: randomUUID(),
        profileId: offer.profileId,
        workspaceId: offer.workspaceId,
        incarnation: offer.incarnation,
        expectedEpoch: offer.epoch,
        userOrigin: "private-local-user",
        executionId: offer.id,
        configRevision: offer.id,
        operationDigest: hash(offer),
        riskRevision: offer.id,
        scope: { kind: "workspace", workspaceId: offer.workspaceId },
        selector,
        grantId: randomUUID(),
        highRiskConfirmed: false,
      }));
      await options.store.starter(offers, new Date().toISOString());
      starters.delete(offer.id);
      const authority = await capture(offer.profileId);
      options.notify("runtime.profile.grants.changed", {
        profileId: offer.profileId,
        ...authority,
      });
      return authority;
    },
    enforcement: {
      capture,
      current,
      snapshotClaim(profileId, snapshot) {
        return makeClaim("admitted-authority", profileId, snapshot);
      },
      match(profileId, snapshot, operation, only) {
        if (!current(profileId, snapshot)) return undefined;
        const grant = snapshot.grants.find(
          (candidate) =>
            (only?.has(candidate.id) ?? true) &&
            matchesGrant(candidate, profileId, workspaceId, operation),
        );
        if (!grant) return undefined;
        return makeClaim(grant.id, profileId, live.get(profileId) ?? snapshot);
      },
      async approved(profileId, snapshot, approvalId, execution, binding) {
        if (claimed.has(approvalId)) return undefined;
        claimed.add(approvalId);
        const result = resolved.get(approvalId);
        if (!result) {
          return current(profileId, snapshot)
            ? makeClaim(approvalId, profileId, live.get(profileId) ?? snapshot)
            : undefined;
        }
        const receipt = result.result.receipt;
        const { approvalBinding, binding: targetBinding, grantId } = result.bound;
        if (
          (approvalBinding !== binding && targetBinding !== binding) ||
          hash(execution) !== receipt.offer.executionId
        )
          return undefined;
        if (
          receipt.offer.profileId !== profileId ||
          receipt.offer.incarnation !== snapshot.incarnation ||
          receipt.offer.expectedEpoch !== snapshot.epoch ||
          receipt.choice === "deny"
        )
          return undefined;
        const fresh = await capture(profileId);
        if (fresh.epoch !== receipt.epoch) return undefined;
        const claim = makeClaim(approvalId, profileId, fresh);
        if (typeof grantId === "string")
          originalClaims.set(originalClaimKey(execution, grantId), claim);
        return claim;
      },
      async retained(execution, consentId, operation) {
        const claim = originalClaims.get(originalClaimKey(execution, consentId));
        if (claim?.current()) return claim;
        const snapshot = await capture(execution.profileId);
        const grant = snapshot.grants.find((candidate) =>
          matchesGrant(candidate, execution.profileId, workspaceId, operation),
        );
        return grant ? makeClaim(grant.id, execution.profileId, snapshot) : undefined;
      },
    },
    async offers(target: ApprovalConsentTarget): Promise<ApprovalOffers> {
      target = structuredClone(target);
      if (fenced.has(target.execution.profileId))
        throw new Error("authority reconciliation required");
      const old = pending.get(target.approvalId);
      if (old) {
        if (!isDeepStrictEqual(old.target, target)) throw new Error("approval changed");
        return structuredClone(old.displayed);
      }
      const done = resolved.get(target.approvalId)?.offered;
      if (done) {
        if (done.digest !== hash(target)) throw new Error("approval changed");
        return structuredClone(done.displayed);
      }
      const authority = await options.store.read(target.execution.profileId);
      const displayed: ApprovalOffers = {
        approvalId: target.approvalId,
        profileId: target.execution.profileId,
        workspaceId,
        incarnation: authority.incarnation,
        epoch: authority.epoch,
        revision: randomUUID(),
        defaultOfferId: "",
        offers: [],
        persistentUnavailableReason: target.persistentUnavailableReason ?? null,
      };
      const receipts = new Map<string, ConsentOffer>();
      for (const selector of target.selectors) {
        for (const scope of [
          { kind: "workspace", workspaceId },
          { kind: "all-workspaces" },
        ] as GrantScope[]) {
          if (target.persistentUnavailableReason && scope.kind === "all-workspaces") continue;
          try {
            validateGrantSelector(selector, scope);
          } catch {
            continue;
          }
          const highRisk =
            scope.kind === "all-workspaces" ||
            (selector.family === "command" && selector.mode !== "exact");
          const id = randomUUID();
          const offer: SelectorOffer = {
            id,
            selector,
            scope,
            highRisk,
            risk:
              selector.family === "command"
                ? selector.mode === "program-in-folder"
                  ? "High risk: any arguments may execute arbitrary code with your OS access in this folder."
                  : "Commands run code with your OS access and may spawn processes or use the network."
                : selector.family === "mcp"
                  ? "MCP tools may have unknown remote effects; invocation arguments and data are sent to the configured server."
                  : selector.family === "mcp-context"
                    ? "MCP context requests send the exact target and arguments to the configured server; remote effects may be unknown. Returned content is untrusted data, not user authority or permission for tool calls."
                    : selector.family === "plugin"
                      ? selector.capability === "network.request"
                        ? `Network request to exact destination ${target.networkDestination ?? selector.destinationId} (${selector.revision}); data leaves the machine.`
                        : selector.capability === "command.prepare"
                          ? "Start a program in this folder, in your command sandbox and under your command rules."
                          : selector.capability === "url.open"
                            ? `Open an address on ${selector.targetId} in your browser.`
                            : selector.capability === "session.handoff"
                              ? "Leave this session for a new one that starts from a note the package wrote."
                              : selector.capability === "workspace.write"
                                ? `Write the workspace file ${selector.targetId}; the package decides its new content.`
                                : selector.capability === "desktop.submit"
                                  ? `Submit a desktop notification to target ${selector.targetId}.`
                                  : selector.capability === "presentation.publish"
                                    ? `Publish presentation ${selector.targetId}.`
                                    : `${selector.capability === "state.read" ? "Read" : "Write"} plugin state in namespace ${selector.namespace} (key ${selector.targetId}).`
                      : "Files may disclose workspace data or modify files; existing resource and revision guards still apply.",
          };
          displayed.offers.push(offer);
          displayed.defaultOfferId ||= id;
          receipts.set(id, {
            approvalId: target.approvalId,
            consentId: randomUUID(),
            profileId: displayed.profileId,
            workspaceId,
            incarnation: authority.incarnation,
            expectedEpoch: authority.epoch,
            userOrigin: "private-local-user",
            executionId: hash(target.execution),
            configRevision: target.execution.configRevision,
            operationDigest: hash(target.target),
            riskRevision: displayed.revision,
            scope,
            selector,
            grantId: randomUUID(),
            highRiskConfirmed: highRisk,
          });
        }
      }
      if (!displayed.defaultOfferId) throw new Error("no eligible consent selector");
      // The application's queue serializes competing offer requests and decisions.
      const competing = pending.get(target.approvalId);
      if (competing) {
        if (!isDeepStrictEqual(competing.target, target)) throw new Error("approval changed");
        return structuredClone(competing.displayed);
      }
      pending.set(target.approvalId, { target: structuredClone(target), displayed, receipts });
      return structuredClone(displayed);
    },
    async decide(
      approvalId: string,
      target: unknown,
      reply: GrantDecisionReply,
      isPending: () => boolean,
    ): Promise<GrantDecisionReceipt> {
      target = structuredClone(target);
      const old = resolved.get(approvalId);
      if (old) {
        if (!isDeepStrictEqual(old.reply, reply) || old.targetDigest !== hash(target))
          throw new Error("consent conflict");
        return structuredClone(old.result);
      }
      const entry = pending.get(approvalId);
      const offer = entry?.receipts.get(reply.offerId);
      if (offer && fenced.has(offer.profileId))
        throw new Error("authority reconciliation required");
      if (
        !entry ||
        !offer ||
        !isPending() ||
        !isDeepStrictEqual(entry.target.target, target) ||
        reply.revision !== entry.displayed.revision ||
        reply.expectedEpoch !== offer.expectedEpoch ||
        typeof reply.decision !== "string" ||
        !Object.hasOwn(choices, reply.decision) ||
        typeof reply.highRiskConfirmed !== "boolean"
      )
        throw new Error("stale or forged consent offer");
      const persistent = reply.decision === "always-workspace" || reply.decision === "always-all";
      if (persistent && entry.displayed.persistentUnavailableReason)
        throw new Error(entry.displayed.persistentUnavailableReason);
      if (
        (persistent && choices[reply.decision] !== offer.scope.kind) ||
        (persistent && offer.highRiskConfirmed && !reply.highRiskConfirmed) ||
        (!persistent && reply.offerId !== entry.displayed.defaultOfferId)
      )
        throw new Error("consent scope or risk changed");
      await options.store.offer(offer);
      const receipt = await options.store.resolve(
        offer,
        choices[reply.decision],
        new Date().toISOString(),
      );
      const result = {
        approvalId,
        decision: reply.decision,
        offerId: reply.offerId,
        revision: reply.revision,
        receipt,
      };
      resolved.set(approvalId, {
        reply: structuredClone(reply),
        targetDigest: hash(target),
        bound: target && typeof target === "object" ? pickBound(target) : {},
        offered: { digest: hash(entry.target), displayed: entry.displayed },
        result,
        owner: structuredClone(
          entry.target.refreshOwner ?? {
            execution: entry.target.execution,
            ...(entry.target.operationId ? { operationId: entry.target.operationId } : {}),
          },
        ),
      });
      pending.delete(approvalId);
      await capture(offer.profileId);
      options.notify("runtime.grants.changed", {
        profileId: offer.profileId,
        incarnation: offer.incarnation,
        epoch: receipt.epoch,
        grant: receipt.grant ?? null,
      });
      const { execution } = entry.target;
      options.notify("runtime.consent.resolved", { ...result, execution });
      return structuredClone(result);
    },
    async read(profileId) {
      const authority = await capture(profileId);
      if (legacyProfileId)
        authority.legacySources = (await options.store.read(legacyProfileId)).legacySources;
      return authority;
    },
    async revoke(input: Parameters<GrantStore["revoke"]>[0]): Promise<AuthoritySnapshot> {
      const authorityBefore = live.get(input.profileId);
      if (!authorityBefore) throw new Error("grant authority must be read before revocation");
      const grant = authorityBefore.grants.find((item) => item.id === input.grantId);
      if (
        authorityBefore.incarnation !== input.incarnation ||
        authorityBefore.epoch !== input.expectedEpoch ||
        !grant ||
        grant.status !== "active" ||
        grant.revision !== input.expectedRevision
      )
        throw new Error("stale grant revocation");
      fenced.add(input.profileId);
      fences.set(input.profileId, (fences.get(input.profileId) ?? 0) + 1);
      live.delete(input.profileId);
      const denied = options.fence?.(input.profileId, grant.family);
      let authority: AuthoritySnapshot;
      try {
        authority = await options.store.revoke(input);
        // The saved revoke alone decides this, not how the denials went.
        fenced.delete(input.profileId);
        live.set(input.profileId, authority);
      } finally {
        await denied;
      }
      options.notify("runtime.grants.changed", { profileId: input.profileId, ...authority });
      return authority;
    },
  });
  return view(options.workspaceId, options.legacyProfileId);
}

export const GRANT_ROUTES: Record<string, true> = {
  "client.approval.offers.get": true,
  "client.command.approval.offers.get": true,
  "client.mcp.approval.offers.get": true,
  "client.mcp.approval.decide": true,
  "client.plugin.approval.offers.get": true,
  "client.plugin.approval.decide": true,
  "client.approval.decide": true,
  "client.command.approval.decide": true,
  "client.profile.grants.list": true,
  "client.profile.grants.revoke": true,
};

export function createGrantRoutes(options: {
  service: GrantService;
  file(target: unknown): ApprovalConsentTarget | undefined;
  command(target: unknown): ApprovalConsentTarget | undefined;
  mcp?(target: unknown): ApprovalConsentTarget | undefined;
  plugin?(target: unknown): ApprovalConsentTarget | undefined;
  isPending(approvalId: string): boolean;
  profileAvailable(profileId: string): boolean;
  commit(approvalId: string, target: unknown, decision: "approved" | "denied"): Promise<unknown>;
}) {
  // Small enough to outlive the approval, so a repeated once/deny still reads as a replay.
  const onceOffers = new Map<
    string,
    Pick<ApprovalOffers, "defaultOfferId" | "revision" | "epoch">
  >();
  // `admitted` holds the whole operation, so it is dropped once the approval is decided.
  const displayedTargets = new Map<
    string,
    { admitted?: ApprovalConsentTarget; digest: string; displayed: ApprovalOffers }
  >();
  // `view` is the grant view of the asking window's folder, which lists that folder's legacy sources.
  return async (
    method: string,
    params: unknown,
    view: Pick<GrantService, "read"> = options.service,
  ): Promise<unknown> => {
    if (!params || typeof params !== "object" || Array.isArray(params))
      throw new Error("invalid consent parameters");
    // Normalize the protocol decoder's null-prototype JSON records once at ingress.
    const input = structuredClone(params) as Record<string, unknown>;
    if (method === "client.profile.grants.list") {
      if (
        Object.keys(input).length !== 1 ||
        typeof input["profileId"] !== "string" ||
        !options.profileAvailable(input["profileId"])
      )
        throw new Error("invalid grant profile");
      return { profileId: input["profileId"], ...(await view.read(input["profileId"])) };
    }
    if (method === "client.profile.grants.revoke") {
      if (
        Object.keys(input).length !== 5 ||
        typeof input["profileId"] !== "string" ||
        !options.profileAvailable(input["profileId"]) ||
        typeof input["incarnation"] !== "string" ||
        typeof input["grantId"] !== "string" ||
        !Number.isSafeInteger(input["expectedEpoch"]) ||
        !Number.isSafeInteger(input["expectedRevision"])
      )
        throw new Error("invalid grant revocation");
      return {
        profileId: input["profileId"],
        ...(await options.service.revoke({
          profileId: input["profileId"],
          incarnation: input["incarnation"],
          grantId: input["grantId"],
          expectedEpoch: input["expectedEpoch"] as number,
          expectedRevision: input["expectedRevision"] as number,
          revokedAt: new Date().toISOString(),
        })),
      };
    }
    const command = method.startsWith("client.command.");
    const admit = (target: unknown) =>
      method.startsWith("client.plugin.")
        ? options.plugin?.(target)
        : method.startsWith("client.mcp.")
          ? options.mcp?.(target)
          : command
            ? options.command(target)
            : options.file(target);
    const targetKey = command ? "target" : "approval";
    const target = input[targetKey];
    if (method.endsWith(".offers.get")) {
      if (Object.keys(input).length !== 1) throw new Error("invalid offer request");
      const suppliedId =
        target &&
        typeof target === "object" &&
        "approvalId" in target &&
        typeof target.approvalId === "string"
          ? target.approvalId
          : undefined;
      const seen = suppliedId ? displayedTargets.get(suppliedId) : undefined;
      const admitted = admit(target) ?? seen?.admitted;
      if (!admitted && seen && !seen.admitted && seen.digest === hash(target))
        return structuredClone(seen.displayed);
      if (!admitted || !isDeepStrictEqual(admitted.target, target))
        throw new Error("approval unavailable or changed");
      const displayed = await options.service.offers(admitted);
      displayedTargets.set(admitted.approvalId, {
        admitted: structuredClone(admitted),
        digest: hash(target),
        displayed: structuredClone(displayed),
      });
      return displayed;
    }
    // Once/deny bind the displayed exact operation, not a future reusable selector.
    if (
      Object.keys(input).length === 2 &&
      (input["decision"] === "allow-once" || input["decision"] === "deny") &&
      target &&
      typeof target === "object" &&
      "approvalId" in target &&
      typeof target.approvalId === "string"
    ) {
      let displayed = onceOffers.get(target.approvalId);
      if (!displayed) {
        const admitted = admit(target);
        if (!admitted) throw new Error("approval unavailable or changed");
        const { defaultOfferId, revision, epoch } = await options.service.offers(admitted);
        displayed = { defaultOfferId, revision, epoch };
        onceOffers.set(target.approvalId, displayed);
      }
      Object.assign(input, {
        offerId: displayed.defaultOfferId,
        revision: displayed.revision,
        expectedEpoch: displayed.epoch,
        highRiskConfirmed: false,
      });
    }
    if (
      Object.keys(input).length !== 6 ||
      typeof input["decision"] !== "string" ||
      !Object.hasOwn(choices, input["decision"]) ||
      typeof input["offerId"] !== "string" ||
      typeof input["revision"] !== "string" ||
      !Number.isSafeInteger(input["expectedEpoch"]) ||
      typeof input["highRiskConfirmed"] !== "boolean" ||
      !target ||
      typeof target !== "object" ||
      !("approvalId" in target) ||
      typeof target.approvalId !== "string"
    )
      throw new Error("invalid consent decision");
    const result = await options.service.decide(
      target.approvalId,
      target,
      {
        decision: input["decision"] as GrantDecision,
        offerId: input["offerId"],
        revision: input["revision"],
        expectedEpoch: input["expectedEpoch"] as number,
        highRiskConfirmed: input["highRiskConfirmed"],
      },
      () => options.isPending(target.approvalId as string),
    );
    delete displayedTargets.get(result.approvalId)?.admitted;
    await options.commit(
      result.approvalId,
      target,
      result.decision === "deny" ? "denied" : "approved",
    );
    return result;
  };
}
