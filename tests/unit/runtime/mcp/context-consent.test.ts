import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { McpContextEntry } from "../../../../packages/protocol/src/mcp-context.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  createGrantService,
  type GrantDecision,
} from "../../../../packages/runtime/src/service/grants.ts";
import {
  authorizeMcpContext,
  mcpContextDeclarationBinding,
  type McpContextConsentTarget,
} from "../../../../packages/runtime/src/mcp/context-consent.ts";

const execution = {
  profileId: "profile-a",
  runId: "context-run",
  generation: "context-generation",
  configRevision: "saved:1",
};
function entry(family: "resources" | "prompts", target: string): McpContextEntry {
  const descriptor =
    family === "resources"
      ? { uri: target, name: "Saved data" }
      : { name: target, arguments: [{ name: "text", required: true }] };
  const protocolVersion = "2026-07-28";
  return {
    reference: "a".repeat(64),
    family,
    target,
    descriptor,
    provenance: {
      serverIdentity: "configured-server",
      protocolVersion,
      declarationBinding: mcpContextDeclarationBinding(descriptor, protocolVersion),
      generation: "discovery:1",
    },
  };
}

it("MCP context consent persists only the exact resource or prompt grant and revokes live claims", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-context-consent-"));
  const journal = await openJournal(join(directory, "journal.sqlite"));
  try {
    const grants = createGrantService({
      store: journal.grants,
      workspaceId: "workspace-a",
      notify() {},
    });
    const resource = entry("resources", "file:///workspace/readme.txt");
    let requests = 0;
    const approve = async (target: McpContextConsentTarget) => {
      requests++;
      const displayed = await grants.offers(target);
      const offer = displayed.offers.find((candidate) => candidate.scope.kind === "workspace");
      if (!offer) throw new Error("missing exact workspace offer");
      await grants.decide(
        target.approvalId,
        target.target,
        {
          decision: "always-workspace",
          offerId: offer.id,
          revision: displayed.revision,
          expectedEpoch: displayed.epoch,
          highRiskConfirmed: offer.highRisk,
        },
        () => true,
      );
      return true;
    };
    const authorize = async (
      selected: McpContextEntry,
      args: Record<string, string>,
      request = approve,
    ) =>
      authorizeMcpContext({
        operationId: randomUUID(),
        execution,
        serverId: "server",
        entry: selected,
        arguments: args,
        authority: await grants.enforcement.capture(execution.profileId),
        grants: grants.enforcement,
        request,
        isCurrent: () => true,
      });
    const first = await authorize(resource, {});
    expect(first?.current()).toBe(true);
    const remembered = await authorize(resource, {}, async () => {
      throw new Error("remembered exact grant must not ask again");
    });
    expect(remembered?.current()).toBe(true);
    expect(requests).toBe(1);
    expect(
      await authorize(entry("resources", "file:///workspace/other.txt"), {}, async () => false),
    ).toBeUndefined();
    expect(
      await authorize(entry("prompts", "review"), { text: "review me" }, async () => false),
    ).toBeUndefined();
    const authority = await grants.read(execution.profileId);
    const grant = authority.grants.find((candidate) => candidate.selector.family === "mcp-context");
    if (!grant) throw new Error("exact context grant was not persisted");
    await grants.revoke({
      profileId: execution.profileId,
      incarnation: authority.incarnation,
      expectedEpoch: authority.epoch,
      grantId: grant.id,
      expectedRevision: grant.revision,
      revokedAt: "2026-10-27T00:00:00.000Z",
    });
    expect(first?.current()).toBe(false);
    expect(remembered?.current()).toBe(false);
    expect(await authorize(resource, {}, async () => false)).toBeUndefined();
  } finally {
    await journal.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("MCP context once consent cannot survive changed arguments source or a second operation", async () => {
  for (const changed of ["none", "arguments", "source"] as const) {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-context-once-"));
    const journal = await openJournal(join(directory, "journal.sqlite"));
    try {
      const grants = createGrantService({
        store: journal.grants,
        workspaceId: "workspace-a",
        notify() {},
      });
      const prompt = entry("prompts", "review");
      const args = { text: "reviewed" };
      let current = true;
      let requests = 0;
      const request = async (target: McpContextConsentTarget) => {
        requests++;
        if (requests > 1) return false;
        const displayed = await grants.offers(target);
        const decision: GrantDecision = "allow-once";
        await grants.decide(
          target.approvalId,
          target.target,
          {
            decision,
            offerId: displayed.defaultOfferId,
            revision: displayed.revision,
            expectedEpoch: displayed.epoch,
            highRiskConfirmed: false,
          },
          () => true,
        );
        if (changed === "arguments") args.text = "not reviewed";
        if (changed === "source") current = false;
        return true;
      };
      const authorize = async () =>
        authorizeMcpContext({
          operationId: randomUUID(),
          execution,
          serverId: "server",
          entry: prompt,
          arguments: args,
          authority: await grants.enforcement.capture(execution.profileId),
          grants: grants.enforcement,
          request,
          isCurrent: () => current,
        });
      const first = await authorize();
      expect(first?.current() ?? false).toBe(changed === "none");
      current = true;
      expect(await authorize()).toBeUndefined();
      expect(requests).toBe(2);
    } finally {
      await journal.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }
});
