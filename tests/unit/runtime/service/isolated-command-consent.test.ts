import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  commandApprovalConsent,
  createGrantRoutes,
  createGrantService,
  type ApprovalConsentTarget,
} from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

const node = realpathSync(process.execPath);
const execution = { profileId: "p", runId: "run", generation: "g", configRevision: "c" };

/** The real grant routes over a real journal, with the command target built as the runtime builds it. */
async function setup() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-isolated-consent-"));
  const workspace = join(root, "workspace");
  const copy = join(root, "state", "copies", "child-1");
  mkdirSync(workspace);
  mkdirSync(copy, { recursive: true });
  const journal = await openJournal(join(root, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const committed: string[] = [];
  const open = new Map<string, ApprovalConsentTarget>();
  const routes = createGrantRoutes({
    service,
    file: () => undefined,
    command: (target) => open.get((target as { approvalId: string }).approvalId),
    isPending: (id) => open.has(id) && !committed.includes(id),
    profileAvailable: () => true,
    commit: async (id, _target, decision) => {
      committed.push(`${id}:${decision}`);
    },
  });
  let count = 0;
  const ask = (isolated: boolean) => {
    const approvalId = `approval-${++count}`;
    const cwd = isolated ? copy : workspace;
    const target = { approvalId, callId: "c", execution, binding: "b" };
    open.set(approvalId, {
      approvalId,
      target,
      execution,
      ...commandApprovalConsent(
        { executable: node, argv: ["-p", "1"], cwd, environment: {} },
        {},
        workspace,
        isolated ? copy : undefined,
      ),
    });
    return target;
  };
  return {
    routes,
    ask,
    committed,
    close: async () => {
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("an isolated copy outside the workspace is answered once or denied, and never offered a persistent choice", async () => {
  const h = await setup();
  try {
    const allowed = h.ask(true);
    const offers = (await h.routes("client.command.approval.offers.get", {
      target: allowed,
    })) as { offers: { scope: { kind: string } }[]; persistentUnavailableReason: string | null };
    expect(offers.persistentUnavailableReason).toMatch(/always ask/u);
    await h.routes("client.command.approval.decide", { target: allowed, decision: "allow-once" });
    expect(h.committed).toEqual([`${allowed.approvalId}:approved`]);

    const refused = h.ask(true);
    const shown = (await h.routes("client.command.approval.offers.get", {
      target: refused,
    })) as { offers: { id: string }[]; revision: string; epoch: number };
    await expect(
      h.routes("client.command.approval.decide", {
        target: refused,
        decision: "always-workspace",
        offerId: shown.offers[0]?.id,
        revision: shown.revision,
        expectedEpoch: shown.epoch,
        highRiskConfirmed: true,
      }),
    ).rejects.toThrow(/always ask/u);
    await h.routes("client.command.approval.decide", { target: refused, decision: "deny" });
    expect(h.committed).toEqual([`${allowed.approvalId}:approved`, `${refused.approvalId}:denied`]);
  } finally {
    await h.close();
  }
});

it("the same command in the workspace itself still offers to be remembered", async () => {
  const h = await setup();
  try {
    const own = h.ask(false);
    const shown = (await h.routes("client.command.approval.offers.get", {
      target: own,
    })) as { offers: { id: string; scope: { kind: string } }[]; revision: string; epoch: number };
    expect(shown.offers.some((offer) => offer.scope.kind === "workspace")).toBe(true);
    const offer = shown.offers.find((candidate) => candidate.scope.kind === "workspace");
    await h.routes("client.command.approval.decide", {
      target: own,
      decision: "always-workspace",
      offerId: offer?.id,
      revision: shown.revision,
      expectedEpoch: shown.epoch,
      highRiskConfirmed: false,
    });
    expect(h.committed).toEqual([`${own.approvalId}:approved`]);
  } finally {
    await h.close();
  }
});
