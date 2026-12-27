import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { version } from "../../../packages/runtime/src/package-version.ts";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { createPluginRuntime } from "../../../packages/runtime/src/plugins/runtime.ts";
import { PrivatePluginManagement } from "../../../packages/runtime/src/service/plugin-management.ts";
import { createGrantService } from "../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../packages/runtime/src/storage/journal.ts";
import { selectPluginTools } from "../../../packages/runtime/src/plugins/tools.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { scratch, write } from "./fixture.ts";

const packageRoot = resolve(import.meta.dirname, "..");

it("installs through review, reads under consent, edits only after approval and never leaves the workspace", async () => {
  const root = scratch("app");
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const original = write(workspace, "nb.ipynb");
  write(root, "outside.ipynb");
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const consent = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const approvals: string[] = [];
  const operations: ControlObject[] = [];
  let deny = "notebook.edit";
  const request: Parameters<typeof createPluginRuntime>[0]["consent"] = {
    enforcement: consent.enforcement,
    async request(target) {
      const tool = target.target.selector.targetId;
      approvals.push(tool);
      operations.push(JSON.parse(target.target.operation));
      const offer = await consent.offers(target);
      const allowed = tool !== deny;
      await consent.decide(
        target.approvalId,
        target.target,
        {
          decision: allowed ? "allow-once" : "deny",
          offerId: offer.defaultOfferId,
          expectedEpoch: offer.epoch,
          revision: offer.revision,
          highRiskConfirmed: true,
        },
        () => true,
      );
      return allowed;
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
        packages: [{ origin: "local:sypi-notebook", packageId: "notebook", enabled: true }],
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
    const manifest = JSON.parse(
      readFileSync(join(packageRoot, "sypi-plugin.json"), "utf8"),
    ) as PluginManifest;
    const artifact = builtArtifact(join(packageRoot, `sypi-notebook-${version()}.tgz`));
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
      selectors: manifest.tools.map((tool) => ({
        origin: manifest.identity.origin,
        packageId: manifest.identity.id,
        contributionId: tool.contributionId,
      })),
      scope,
      owner: {
        identity: scope,
        profileId: "profile",
        configRevision: "config",
        submissionId: "submission",
        clientId: "user",
        admittedConfig: {},
        permissionCeiling: runtime.permissions({ profileId: "profile" }),
      },
    });
    const tool = (id: string) => {
      const found = tools.find((entry) => entry.plugin.key.contributionId === id);
      if (!found) throw new Error(`Missing ${id}`);
      return found;
    };
    const ok = async (id: string, args: ControlObject) => {
      const result = await tool(id).invoke(args);
      expect(result, JSON.stringify(result)).toMatchObject({ status: "completed" });
      return result.output as ControlObject;
    };

    const cell = (input: ControlObject) =>
      ok("notebook.read", input).then(
        (out) => out as { cells: { index: number; source: string }[]; revision: string },
      );
    expect(
      tools.map((entry) => entry.plugin.key.contributionId).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["notebook.cell_code", "notebook.edit", "notebook.read"]);
    const read = await cell({ path: "nb.ipynb", limit: 2 });
    expect(read).toMatchObject({ type: "notebook", count: 4, truncated: true, language: "python" });
    expect(read.cells.map((c) => c.index)).toEqual([0, 1]);

    const edit = {
      path: "nb.ipynb",
      action: "replace",
      index: 3,
      oldText: "raw text",
      newText: "edited",
      expectedRevision: read.revision,
    };
    expect(await tool("notebook.edit").invoke(edit)).toMatchObject({ status: "cancelled" });
    expect(readFileSync(join(workspace, "nb.ipynb"), "utf8")).toBe(original);
    expect(operations.at(-1)).toMatchObject({
      kind: "tool.invoke",
      everyCall: true,
      arguments: { oldText: "raw text", newText: "edited" },
    });
    deny = "";
    expect(await ok("notebook.edit", edit)).toMatchObject({
      ok: true,
      action: "replace",
      index: 3,
    });
    expect(JSON.parse(readFileSync(join(workspace, "nb.ipynb"), "utf8")).cells[3].source).toEqual([
      "edited",
    ]);
    // Every call asks again, and a stale revision is a refusal result, not a write.
    expect(await ok("notebook.edit", edit)).toMatchObject({ ok: false, refused: true });
    expect(approvals.filter((id) => id === "notebook.edit")).toHaveLength(3);

    expect(await ok("notebook.cell_code", { path: "nb.ipynb", index: 1 })).toMatchObject({
      delegate: "eval.run",
      language: "python",
      // The host lists the tools of the active packages; the code kernels package is not among them.
      kernel: "missing",
    });
    expect(await ok("notebook.read", { path: "../outside.ipynb" })).toMatchObject({
      refused: true,
    });
    expect(approvals).toEqual(expect.arrayContaining(["notebook.read", "notebook.cell_code"]));
  } finally {
    // Open hosts and journal files would outlive the test and can block removing the folder.
    await runtime.close();
    await journal.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
