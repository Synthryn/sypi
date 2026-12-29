import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { createPluginRuntime } from "../../../packages/runtime/src/plugins/runtime.ts";
import { PrivatePluginManagement } from "../../../packages/runtime/src/service/plugin-management.ts";
import { createGrantService } from "../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../packages/runtime/src/storage/journal.ts";
import { selectPluginTools } from "../../../packages/runtime/src/plugins/tools.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";

const packageRoot = resolve(import.meta.dirname, "..");

it("delivers a note larger than one host string in pages that rebuild it, instead of refusing the reply", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-vault-app-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  const notes = join(root, "notes");
  mkdirSync(workspace);
  mkdirSync(notes);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const big = Array.from({ length: 3000 }, (_, i) => `line ${i} é€ — text`).join("\n");
  expect(Buffer.byteLength(big)).toBeGreaterThan(16_384 * 2);
  writeFileSync(join(notes, "Big.md"), big);
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const consent = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const request: Parameters<typeof createPluginRuntime>[0]["consent"] = {
    enforcement: consent.enforcement,
    async request(target) {
      const offer = await consent.offers(target);
      await consent.decide(
        target.approvalId,
        target.target,
        {
          decision: "allow-once",
          offerId: offer.defaultOfferId,
          expectedEpoch: offer.epoch,
          revision: offer.revision,
          highRiskConfirmed: true,
        },
        () => true,
      );
      return true;
    },
  };
  const runtime = createPluginRuntime({
    stateDirectory,
    workspaceDirectory: workspace,
    runtimeId: "runtime",
    purgeProfiles: () => ["profile"],
    profiles: () => [
      {
        profileId: "profile",
        configRevision: "config",
        config: {},
        packages: [{ origin: "local:sypi-vault", packageId: "vault", enabled: true }],
      },
    ],
    grants: journal.grants,
    consent: request,
    activate() {},
  });
  runtime.dispatcher.bindToolConsent(consent.enforcement, (target, context) =>
    request.request(target, context),
  );
  const management = new PrivatePluginManagement({
    stateDirectory,
    workspaceDirectory: workspace,
    host: runtime.host,
  });
  try {
    const artifact = builtArtifact(join(packageRoot, `sypi-vault-${version()}.tgz`));
    const digest = `sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`;
    const reviewed = await management.review("user", artifact, digest);
    await management.approve("user", reviewed.reviewId, "profile");
    const scope = {
      runtimeId: "runtime",
      profileId: "profile",
      historyId: "history",
      sessionId: "session",
      runId: "run",
      operationId: "op",
      generation: management.list().generation,
      configRevision: "config",
    };
    const tools = selectPluginTools({
      dispatcher: runtime.dispatcher,
      selectors: [{ origin: "local:sypi-vault", packageId: "vault", contributionId: "address" }],
      scope,
      owner: {
        identity: scope,
        profileId: "profile",
        configRevision: "config",
        submissionId: "submission",
        clientId: "user",
        admittedConfig: {
          profileId: "profile",
          sections: {
            pluginConfiguration: {
              values: {
                hostSettings: [
                  { origin: "local:sypi-vault", packageId: "vault", value: { vaults: [notes] } },
                ],
              },
            },
          },
        },
        permissionCeiling: runtime.permissions({ profileId: "profile" }),
      },
    });
    const address = tools[0];
    if (!address) throw new Error("Missing address tool");
    const page = async (query: string) => {
      const result = await address.invoke({ path: "notes/Big", query });
      expect(result, JSON.stringify(result)).toMatchObject({ status: "completed" });
      return (result.output as ControlObject)["text"] as string;
    };
    let rebuilt = "";
    let query = "";
    let pages = 0;
    for (;;) {
      const text = await page(query);
      pages++;
      const cut = /\n\[reply cut: bytes \d+-\d+ of \d+; continue with \?offset=(\d+)/u.exec(text);
      rebuilt += cut ? text.slice(0, cut.index) : text;
      if (!cut) break;
      query = `offset=${cut[1]}`;
    }
    expect(pages).toBeGreaterThan(2);
    expect(rebuilt).toBe(big);
  } finally {
    // Windows does not remove a database that is still open.
    await runtime.close();
    await journal.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
