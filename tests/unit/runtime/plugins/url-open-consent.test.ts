import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import {
  openJournal,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  pluginConsentPreparation,
  type PluginConsentTarget,
} from "../../../../packages/runtime/src/plugins/dispatch-effects.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";

const occurrence = {
  instance: {
    profileId: "p",
    generation: "g",
    configRevision: "c",
    stateNamespace: "ns",
    package: { origin: "local:deploy", id: "deploy", digest: `sha256:${"a".repeat(64)}` },
  },
  runId: "run",
  configRevision: "c",
  // Even a package that declared the capability asks for each destination.
  permissionMode: "declared",
  operationId: "op",
};

let root: string | undefined;
const temporaryRoots: string[] = [];
const journals: PrivateJournal[] = [];
afterEach(async () => {
  for (const journal of journals.splice(0)) await journal.close();
  for (const made of temporaryRoots.splice(0)) rmSync(made, { recursive: true, force: true });
});

async function setup(approve: boolean) {
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-url-consent-"));
  temporaryRoots.push(root);
  const journal = await openJournal(join(root, "journal.sqlite"));
  journals.push(journal);
  const grants = createGrantService({ store: journal.grants, workspaceId: root, notify() {} });
  const asked: PluginConsentTarget[] = [];
  const prepare = pluginConsentPreparation(
    grants.enforcement,
    async (target) => {
      asked.push(target);
      if (!approve) return false;
      const offers = await grants.offers(target);
      await grants.decide(
        target.approvalId,
        target.target,
        {
          decision: "allow-once",
          offerId: offers.defaultOfferId,
          expectedEpoch: offers.epoch,
          revision: offers.revision,
          highRiskConfirmed: false,
        },
        () => true,
      );
      return true;
    },
    undefined,
    (effect) =>
      effect.kind === "url.open"
        ? `Open ${effect.url} in your browser`
        : effect.kind === "session.handoff"
          ? `Start a new session from this note: ${effect.note}`
          : undefined,
  );
  const context = {
    occurrence,
    occurrenceId: "occ",
    actionId: "act",
    actionRevision: "1",
    signal: new AbortController().signal,
    deadline: performance.now() + 5000,
    assertCurrent() {},
  } as unknown as EffectBackendContext;
  const ask = async (url: string) =>
    prepare({ kind: "url.open", url }, context, (await grants.read("p")).epoch);
  const handoff = async (note: string) =>
    prepare({ kind: "session.handoff", note }, context, (await grants.read("p")).epoch);
  return { asked, ask, handoff };
}

it("asks for the address's origin even though the package declared the capability", async () => {
  const { asked, ask } = await setup(true);
  await ask("https://vercel.com/team/app/deployments/1?tab=logs");
  expect(asked).toHaveLength(1);
  expect(asked[0]?.target.selector).toMatchObject({
    capability: "url.open",
    targetId: "https://vercel.com",
  });
  expect(asked[0]?.target.operation).toBe(
    "Open https://vercel.com/team/app/deployments/1?tab=logs in your browser",
  );
});

it("a refused approval refuses the open", async () => {
  const { ask } = await setup(false);
  await expect(ask("https://vercel.com/")).rejects.toThrow("not-authorized");
});

it("never asks about, and refuses before asking, an address the host would not open", async () => {
  const { asked, ask } = await setup(true);
  for (const url of ["http://example.com/", "file:///etc/passwd", "https://u:p@example.com/"])
    await expect(ask(url)).rejects.toThrow("not-authorized");
  expect(asked).toEqual([]);
});

it("asks before each new-session handoff and refuses it when denied", async () => {
  const yes = await setup(true);
  await yes.handoff("carry on with the parser");
  expect(yes.asked[0]?.target.selector).toMatchObject({ capability: "session.handoff" });
  expect(yes.asked[0]?.target.operation).toBe(
    "Start a new session from this note: carry on with the parser",
  );
  const no = await setup(false);
  await expect(no.handoff("x")).rejects.toThrow("not-authorized");
});
