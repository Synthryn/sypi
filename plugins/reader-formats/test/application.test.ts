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
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { ControlObject } from "../../../packages/protocol/src/session-contract.ts";
import { makeZip } from "./fixtures.ts";

const packageRoot = resolve(import.meta.dirname, "..");

it("installs through review and approval, then reads archive, SQLite and JSON inside the workspace under per-tool consent", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-reader-app-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  writeFileSync(
    join(workspace, "a.zip"),
    makeZip([{ name: "docs/readme.txt", data: Buffer.from("zip body"), deflate: true }]),
  );
  const big = "line of text é\n".repeat(12000);
  writeFileSync(
    join(workspace, "big.zip"),
    makeZip([{ name: "big.txt", data: Buffer.from(big), deflate: true }]),
  );
  writeFileSync(
    join(workspace, "many.zip"),
    makeZip(
      Array.from({ length: 4000 }, (_, i) => ({
        name: `d/${"n".repeat(60)}${i}`,
        data: Buffer.alloc(0),
      })),
    ),
  );
  writeFileSync(join(workspace, "data.json"), '{"users":[{"name":"ann"},{"name":"bob"}]}');
  writeFileSync(join(root, "outside.json"), "{}");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(workspace, "app.db"));
  db.exec("CREATE TABLE t(a INTEGER, b TEXT); INSERT INTO t VALUES (1,'x'),(2,'y'),(3,'z');");
  db.close();
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const consent = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const approvals: string[] = [];
  let deny = "sqlite.query";
  const request: Parameters<typeof createPluginRuntime>[0]["consent"] = {
    enforcement: consent.enforcement,
    async request(target) {
      const tool = target.target.selector.targetId;
      approvals.push(tool);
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
        packages: [
          { origin: "local:sypi-reader-formats", packageId: "reader-formats", enabled: true },
        ],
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
    const artifact = builtArtifact(join(packageRoot, `sypi-reader-formats-${version()}.tgz`));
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
    expect(
      tools.map((tool) => tool.plugin.key.contributionId).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual([
      "address",
      "archive.list",
      "archive.read",
      "document.read",
      "json.query",
      "sqlite.query",
    ]);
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

    expect(await ok("archive.list", { path: "a.zip" })).toMatchObject({
      kind: "zip",
      entries: [{ path: "docs/readme.txt", size: 8, dir: false }],
    });
    expect(await ok("archive.read", { path: "a.zip", entry: "docs/readme.txt" })).toMatchObject({
      text: "zip body",
    });
    expect(await ok("json.query", { path: "data.json", query: ".users[*].name" })).toMatchObject({
      kind: "json",
      summary: expect.stringContaining("array (2)"),
    });

    expect(await tool("sqlite.query").invoke({ path: "app.db" })).toMatchObject({
      status: "cancelled",
    });
    deny = "";
    expect(
      await ok("sqlite.query", { path: "app.db", sql: "SELECT a, b FROM t ORDER BY a", limit: 2 }),
    ).toMatchObject({
      columns: ["a", "b"],
      rows: [
        ["1", "x"],
        ["2", "y"],
      ],
      truncated: true,
    });
    expect(await ok("sqlite.query", { path: "app.db" })).toMatchObject({
      rows: [["t", "table", "a INTEGER, b TEXT"]],
    });
    expect(
      await tool("sqlite.query").invoke({ path: "app.db", sql: "DELETE FROM t" }),
    ).toMatchObject({
      status: "failed",
      effects: "none",
      reason: expect.stringContaining("Only SELECT"),
    });

    expect(await ok("address", { path: "app.db/t", query: "order=a DESC&limit=1" })).toMatchObject({
      text: "a | b\n3 | z\n[more rows; continue with ?offset=1]",
    });
    expect(await ok("address", { path: "a.zip/docs/readme.txt", query: "" })).toEqual({
      text: "zip body",
    });
    let rebuilt = "";
    let at = 0;
    for (;;) {
      const { text } = (await ok("address", {
        path: "big.zip/big.txt",
        query: `offset=${at}`,
      })) as {
        text: string;
      };
      const cut = /\n\[entry cut at byte (\d+) of \d+; continue with \?offset=\d+\]$/u.exec(text);
      rebuilt += cut ? text.slice(0, cut.index) : text;
      if (!cut) break;
      at = Number(cut[1]);
    }
    expect(rebuilt).toBe(big);
    const listing = (await ok("address", { path: "many.zip", query: "" })) as { text: string };
    expect(listing.text).toMatch(/\[listing cut; \d+ more; continue with \?offset=\d+\]$/u);
    expect(await tool("address").invoke({ path: "../outside.json", query: "" })).toMatchObject({
      status: "failed",
      effects: "none",
      reason: expect.stringContaining("inside the workspace"),
    });

    expect(await tool("json.query").invoke({ path: "../outside.json" })).toMatchObject({
      status: "failed",
      effects: "none",
      reason: expect.stringContaining("inside the workspace"),
    });
    expect(approvals).toEqual(expect.arrayContaining(["archive.list", "sqlite.query"]));
  } finally {
    // Open hosts and journal files would outlive the test and can block removing the folder.
    await runtime.close();
    await journal.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});
