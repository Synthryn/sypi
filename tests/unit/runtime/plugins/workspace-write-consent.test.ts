import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import {
  openJournal,
  type PrivateJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  describeWrite,
  fileDigest,
} from "../../../../packages/runtime/src/plugins/backends/workspace-files.ts";
import {
  pluginConsentPreparation,
  markDeniedByPerson,
  type PluginConsentTarget,
} from "../../../../packages/runtime/src/plugins/dispatch-effects.ts";
import type { EffectBackendContext } from "../../../../packages/runtime/src/plugins/effects.ts";

const occurrence = {
  instance: {
    profileId: "p",
    generation: "g",
    configRevision: "c",
    stateNamespace: "ns",
    package: { origin: "local:review", id: "review", digest: `sha256:${"a".repeat(64)}` },
  },
  runId: "run",
  configRevision: "c",
  // Even a package that declared the capability asks for each write.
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

async function setup(approve: boolean, byPerson = false) {
  root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-write-consent-"));
  temporaryRoots.push(root);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "AGENTS.md"), "old guidance\n");
  const journal = await openJournal(join(root, "journal.sqlite"));
  journals.push(journal);
  const grants = createGrantService({ store: journal.grants, workspaceId: root, notify() {} });
  const asked: PluginConsentTarget[] = [];
  const prepare = pluginConsentPreparation(
    grants.enforcement,
    async (target) => {
      asked.push(target);
      if (!approve) {
        if (byPerson) markDeniedByPerson(context);
        return false;
      }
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
    (effect) => (effect.kind === "workspace.write" ? describeWrite(workspace, effect) : undefined),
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
  const ask = async () =>
    prepare(
      {
        kind: "workspace.write",
        path: "AGENTS.md",
        expectedDigest: fileDigest("old guidance\n"),
        newText: "new guidance\n",
      },
      context,
      (await grants.read("p")).epoch,
    );
  return { asked, ask };
}

it("asks for a write even though the package declared the capability, naming the file and showing the file it replaces", async () => {
  const { asked, ask } = await setup(true);
  await ask();
  expect(asked).toHaveLength(1);
  expect(asked[0]?.target.selector).toMatchObject({
    capability: "workspace.write",
    targetId: "AGENTS.md",
  });
  expect(JSON.parse(asked[0]?.target.operation ?? "{}")).toMatchObject({
    path: "AGENTS.md",
    oldText: "old guidance\n",
    newText: "new guidance\n",
  });
});

it("a refused approval refuses the write", async () => {
  const { ask } = await setup(false);
  await expect(ask()).rejects.toThrow("not-authorized");
});

it("a person's refusal says so; a refusal for any other reason keeps the bare not-authorized", async () => {
  const person = await setup(false, true);
  await expect(person.ask()).rejects.toThrow("denied-by-person");
  const other = await setup(false);
  await expect(other.ask()).rejects.toThrow(/^not-authorized$/);
});
