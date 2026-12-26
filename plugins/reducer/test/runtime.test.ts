import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { readBundledPackageCatalog } from "../../../packages/runtime/src/plugins/catalog.ts";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { createPluginRuntime } from "../../../packages/runtime/src/plugins/runtime.ts";
import { PrivatePluginManagement } from "../../../packages/runtime/src/service/plugin-management.ts";
import { createGrantService } from "../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../packages/runtime/src/storage/journal.ts";
import { selectPluginTools } from "../../../packages/runtime/src/plugins/tools.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import type { PluginHostJson } from "../../../packages/protocol/src/plugin-host-contract.ts";

it("installed original reader preserves 8192 bytes and command provenance within host wire bounds", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-reducer-wire-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const grants = createGrantService({ store: journal.grants, workspaceId: workspace, notify() {} });
  let deny = true;
  const consent: Parameters<typeof createPluginRuntime>[0]["consent"] = {
    enforcement: grants.enforcement,
    async request(target) {
      const displayed = await grants.offers(target);
      await grants.decide(
        target.approvalId,
        target.target,
        {
          decision: deny ? "deny" : "allow-once",
          offerId: displayed.defaultOfferId,
          expectedEpoch: displayed.epoch,
          revision: displayed.revision,
          highRiskConfirmed: true,
        },
        () => true,
      );
      return !deny;
    },
  };
  const config: PluginHostJson = {
    profileId: "profile",
    sections: { pluginConfiguration: { values: {} } },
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
        config,
        packages: [{ origin: "local:sypi-reducer", packageId: "reducer", enabled: true }],
      },
    ],
    grants: journal.grants,
    consent,
    activate() {},
  });
  runtime.dispatcher.bindToolConsent(grants.enforcement, (target, context) =>
    consent.request(target, context),
  );
  const management = new PrivatePluginManagement({
    stateDirectory,
    workspaceDirectory: workspace,
    host: runtime.host,
  });
  let release: (() => void) | undefined;
  try {
    const artifact = builtArtifact(resolve(`.cache/catalog/sypi-reducer-${version()}.tgz`));
    const entry = readBundledPackageCatalog().packages.find(
      (candidate) => candidate.id === "reducer",
    );
    if (!entry) throw new Error("Curated reducer is unavailable");

    const reviewed = await management.review("user", artifact, entry.artifactSha256);
    await management.approve("user", reviewed.reviewId, "profile");
    const scope = {
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: "run",
      operationId: "operation",
      configRevision: "config",
      generation: management.list().generation,
    };
    const [tool] = selectPluginTools({
      dispatcher: runtime.dispatcher,
      selectors: [
        { origin: "local:sypi-reducer", packageId: "reducer", contributionId: "original-read" },
      ],
      scope,
      owner: {
        identity: scope,
        profileId: "profile",
        configRevision: "config",
        submissionId: "submission",
        clientId: "user",
        admittedConfig: config,
        permissionCeiling: runtime.permissions({ profileId: "profile" }),
      },
    });
    if (!tool) throw new Error("Original reader not installed");
    const bytes = Buffer.from(Array.from({ length: 8192 }, (_, index) => index % 256));
    const origin = {
      kind: "managed-command",
      why: "command provenance ".repeat(450),
      executable: "/fixture/node",
      argv: ["fixture"],
    };
    let reads = 0;
    const read = async () => {
      reads++;
      return {
        status: "available",
        format: "stored-json",
        encoding: "base64",
        offset: 0,
        byteLength: bytes.length,
        totalBytes: bytes.length + 1,
        partial: true,
        final: false,
        base64: bytes.toString("base64"),
        reference: { submissionId: "submission", effectId: "command" },
        origin,
      };
    };
    release = runtime.dispatcher.turns.bindOriginals("run", "profile", "config", read);
    const args = { submissionId: "submission", effectId: "command", offset: 0, length: 8192 };
    expect(await tool.invoke(args)).toMatchObject({ status: "cancelled" });
    expect(reads).toBe(0);
    deny = false;
    const completed = await tool.invoke(args);
    expect(completed).toMatchObject({ status: "completed", output: { status: "available" } });
    if (completed.status !== "completed") throw new Error("Original read did not complete");
    const output = completed.output as { storedJsonRangeChunks: string[] };
    const range = JSON.parse(output.storedJsonRangeChunks.join("")) as {
      base64: string;
      byteLength: number;
      origin: unknown;
    };
    expect(range.byteLength).toBe(8192);
    expect(Buffer.from(range.base64, "base64")).toEqual(bytes);
    expect(range.origin).toEqual(origin);
    expect(reads).toBe(1);
    release();
    release = runtime.dispatcher.turns.bindOriginals("run", "foreign-profile", "config", read);
    expect(await tool.invoke(args)).toMatchObject({ status: "failed" });
    expect(reads).toBe(1);
  } finally {
    release?.();
    await runtime.close();
    await journal.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
