import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { PrivateRuntimeApproval } from "../../../../packages/runtime/src/service/application/types.ts";
import {
  commandConsentSelectors,
  createGrantRoutes,
  createGrantService,
  fileConsentSelectors,
  type GrantDecision,
} from "../../../../packages/runtime/src/service/grants.ts";

it("two clients resolve one exact approval and cannot grant for another profile", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-service-grants-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  const notifications: { method: string; value: unknown }[] = [];
  const service = createGrantService({
    store: journal.grants,
    workspaceId: "workspace-original",
    notify: (method, value) => notifications.push({ method, value }),
  });
  const waiting = new Map<string, PrivateRuntimeApproval>();
  const completed = new Map<string, string>();
  const routes = createGrantRoutes({
    service,
    file: (target) => {
      const approval = [...waiting.values()].find((item) => isDeepStrictEqual(item, target));
      return approval
        ? {
            approvalId: approval.approvalId,
            target: approval,
            execution: approval.execution,
            selectors: fileConsentSelectors("edit", approval.path),
          }
        : undefined;
    },
    command: () => undefined,
    isPending: (id) => waiting.has(id),
    profileAvailable: (id) => ["original", "other"].includes(id),
    commit: async (id, _target, decision) => {
      const old = completed.get(id);
      if (old && old !== decision) throw new Error("competing decision");
      completed.set(id, decision);
      waiting.delete(id);
    },
  });
  let queue = Promise.resolve();
  let loseResponse = false;
  const connect = (): PrivateLocalConnection => ({
    async sendFrame(frame) {
      const call = parseRpcEnvelope(frame);
      if (call.kind !== "request") throw new Error("request required");
      const work = queue.then(async () => {
        try {
          const result = await routes(call.method, call.params);
          if (loseResponse && call.method === "client.approval.decide") {
            loseResponse = false;
            throw new Error("lost committed response");
          }
          return encodeRpcResponse(call.id, {
            result: JSON.parse(JSON.stringify(result)) as ControlObject,
          });
        } catch (error) {
          if (error instanceof Error && error.message === "lost committed response") throw error;
          return encodeRpcResponse(call.id, {
            error: { code: -32007, message: "consent conflict" },
          });
        }
      });
      queue = work.then(
        () => undefined,
        () => undefined,
      );
      return work;
    },
    onFrame: () => () => {},
    onClose: () => () => {},
    close: async () => {},
  });
  const a = createRemoteProfilePeer(connect());
  const b = createRemoteProfilePeer(connect());
  try {
    for (const decision of [
      "deny",
      "allow-once",
      "always-workspace",
      "always-all",
    ] as GrantDecision[]) {
      const approval: PrivateRuntimeApproval = {
        approvalId: `approval-${decision}`,
        approvalBinding: `binding-${decision}`,
        operation: "edit",
        principal: { kind: "model", provider: "responses", model: "synthetic" },
        execution: {
          profileId: "original",
          runId: "run-original",
          generation: "1",
          configRevision: "config-original",
        },
        grantId: "legacy",
        path: "src/[id].tsx",
        resourcePath: join(root, "src/[id].tsx"),
        expectedRevision: "before",
        replacementDigest: "replacement",
        replacement: "after",
      };
      waiting.set(approval.approvalId, approval);
      const [displayed, sibling] = await Promise.all([
        a.getApprovalOffers(approval),
        b.getApprovalOffers(approval),
      ]);
      expect(sibling).toEqual(displayed);
      await expect(
        b.getApprovalOffers({
          ...approval,
          execution: { ...approval.execution, profileId: "other" },
        }),
      ).rejects.toThrow(/consent|grant/u);
      const offer = displayed.offers.find(
        (item) => item.scope.kind === (decision === "always-all" ? "all-workspaces" : "workspace"),
      );
      if (!offer) throw new Error("expected scope offer");
      const choice = { displayed, offerId: offer.id, highRiskConfirmed: offer.highRisk };
      const authorityBefore = await service.read("original");
      const notificationsBefore = notifications.length;
      const malformed = ["deny"] as unknown as GrantDecision;
      await expect(a.decideApproval(approval, malformed, choice)).rejects.toThrow(
        "invalid consent decision",
      );
      await expect(
        a.decideCommandApproval(
          {
            approvalId: approval.approvalId,
            callId: "command",
            execution: approval.execution,
            binding: "command-binding",
          },
          malformed,
          choice,
        ),
      ).rejects.toThrow("invalid consent decision");
      const invalidReply = {
        decision: malformed,
        offerId: offer.id,
        revision: displayed.revision,
        expectedEpoch: displayed.epoch,
        highRiskConfirmed: false,
      };
      await expect(routes("client.approval.decide", { approval, ...invalidReply })).rejects.toThrow(
        "invalid consent decision",
      );
      await expect(
        service.decide(approval.approvalId, approval, invalidReply, () => true),
      ).rejects.toThrow("stale or forged consent offer");
      expect(completed.has(approval.approvalId)).toBe(false);
      expect(waiting.has(approval.approvalId)).toBe(true);
      expect(notifications).toHaveLength(notificationsBefore);
      expect(await service.read("original")).toEqual(authorityBefore);
      await expect(
        routes("client.approval.decide", {
          approval,
          decision,
          offerId: offer.id,
          revision: displayed.revision,
          expectedEpoch: displayed.epoch,
          highRiskConfirmed: true,
          profileId: "other",
        }),
      ).rejects.toThrow(/consent|grant/u);
      await expect(
        a.decideApproval(approval, decision, { ...choice, offerId: "forged-scope" }),
      ).rejects.toThrow(/consent|grant/u);
      await expect(
        a.decideApproval(approval, "always-all", { ...choice, highRiskConfirmed: false }),
      ).rejects.toThrow("consent conflict");
      loseResponse = true;
      const replies = await Promise.allSettled([
        a.decideApproval(approval, decision, choice),
        b.decideApproval(approval, decision === "deny" ? "allow-once" : "deny", choice),
      ]);
      expect(replies.map((reply) => reply.status)).toEqual(["rejected", "rejected"]);
      await b.decideApproval(approval, decision, choice);
      expect(await b.getApprovalOffers(approval)).toEqual(displayed);
      const authority = await a.listProfileGrants("original");
      expect(authority.grants.filter((grant) => grant.createdByConsentId)).toHaveLength(
        decision === "always-workspace" ? 1 : decision === "always-all" ? 2 : 0,
      );
      expect((await a.listProfileGrants("other")).grants).toEqual([]);
      expect(completed.get(approval.approvalId)).toBe(decision === "deny" ? "denied" : "approved");
    }
    const authority = await a.listProfileGrants("original");
    const grant = authority.grants[0];
    if (!grant) throw new Error("expected persisted grant");
    const revoked = await b.revokeProfileGrant(authority, grant);
    expect(revoked.epoch).toBe(authority.epoch + 1);
    expect(revoked.grants.find((item) => item.id === grant.id)).toMatchObject({
      status: "revoked",
      revision: 2,
    });
    await expect(a.revokeProfileGrant(authority, grant)).rejects.toThrow(/consent|grant/u);
    const selectors = commandConsentSelectors(
      { executable: resolve("/usr/bin/grep"), argv: ["src/input.ts"], cwd: root, environment: {} },
      root,
    );
    const command = {
      approvalId: "command",
      target: { command: "exact" },
      execution: { profileId: "original", runId: "run", generation: "1", configRevision: "config" },
      selectors,
    };
    const displayed = await service.offers(command);
    expect(
      displayed.offers.find((item) => item.id === displayed.defaultOfferId)?.selector,
    ).toMatchObject({ mode: "exact", argv: ["src/input.ts"] });
    expect(
      displayed.offers.some(
        (item) => item.selector.family === "command" && item.selector.mode === "positions",
      ),
    ).toBe(true);
    const nonExactCommandOffers = displayed.offers.filter(
      (item) => item.selector.family === "command" && item.selector.mode !== "exact",
    );
    expect(nonExactCommandOffers.length).toBeGreaterThan(0);
    expect(
      nonExactCommandOffers.every((item) => item.scope.kind === "workspace" && item.highRisk),
    ).toBe(true);
    const exactAll = displayed.offers.find((item) => item.scope.kind === "all-workspaces");
    if (!exactAll) throw new Error("expected all-workspaces exact offer");
    await service.decide(
      "command",
      command.target,
      {
        decision: "always-all",
        offerId: exactAll.id,
        expectedEpoch: displayed.epoch,
        revision: displayed.revision,
        highRiskConfirmed: true,
      },
      () => true,
    );
    expect(
      (await journal.grants.read("original")).grants.find((item) => item.family === "command")
        ?.selector,
    ).toEqual(selectors[0]);
    expect(notifications.some((item) => item.method === "runtime.consent.resolved")).toBe(true);
    expect(
      notifications.filter((item) => item.method === "runtime.grants.changed").at(-1)?.value,
    ).toMatchObject({ profileId: "original", epoch: revoked.epoch + 1, grant: { revision: 1 } });
    for (const decision of ["deny", "allow-once"] as const) {
      const target = {
        ...command,
        approvalId: `nonpersistent-${decision}`,
        selectors: fileConsentSelectors("read", "src/[id].tsx"),
        persistentUnavailableReason: "This operation cannot create a persistent grant.",
      };
      const offers = await service.offers(target);
      const reply = {
        decision,
        offerId: offers.defaultOfferId,
        expectedEpoch: offers.epoch,
        revision: offers.revision,
        highRiskConfirmed: false,
      };
      await expect(
        service.decide(
          target.approvalId,
          target.target,
          { ...reply, decision: "always-workspace" },
          () => true,
        ),
      ).rejects.toThrow(target.persistentUnavailableReason);
      const result = await service.decide(target.approvalId, target.target, reply, () => true);
      expect(result.receipt.choice).toBe(decision === "deny" ? "deny" : "once");
      expect(result.receipt.grant).toBeUndefined();
    }
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("starter setup requires exact confirmation and creates only workspace starter grants", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-starter-grants-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: "workspace",
    notify() {},
  });
  try {
    for (const starter of ["General", "Review", "Planning"] as const) {
      const offer = await service.starterOffer(starter, starter);
      // Each starter states its own risk; only General's offer edits files.
      expect(offer.risk.includes("edits create")).toBe(starter === "General");
      expect(offer.risk.toLowerCase()).not.toContain("grant");
      expect((await service.read(starter)).grants).toEqual([]);
      await expect(service.confirmStarter({ ...offer, workspaceId: "other" })).rejects.toThrow(
        "stale or forged starter offer",
      );
      const result = await service.confirmStarter(offer);
      const expectedSelectors =
        starter === "General"
          ? [
              { family: "file", operations: ["read"], resource: { kind: "glob", path: "**" } },
              {
                family: "file",
                operations: ["write", "edit"],
                resource: { kind: "glob", path: "src/**" },
              },
            ]
          : starter === "Review"
            ? [{ family: "file", operations: ["read"], resource: { kind: "glob", path: "**" } }]
            : [];
      expect(result.grants.map((grant) => grant.selector)).toEqual(expectedSelectors);
      expect((await service.read(starter)).grants).toEqual(result.grants);
      // test-lint-allow vacuous-universal: result.grants matches expectedSelectors, which is empty for starters without selectors.
      for (const grant of result.grants) {
        expect(grant.source).toBe("starter");
        expect(grant.scope).toEqual({ kind: "workspace", workspaceId: "workspace" });
      }
      await expect(service.confirmStarter(offer)).rejects.toThrow("stale or forged starter offer");
    }
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
