import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { t } from "tar";
import { createPluginRuntime } from "../../../packages/runtime/src/plugins/runtime.ts";
import { PrivatePluginManagement } from "../../../packages/runtime/src/service/plugin-management.ts";
import { createGrantService } from "../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../packages/runtime/src/storage/journal.ts";
import {
  selectPluginTools,
  type SelectedPluginTool,
} from "../../../packages/runtime/src/plugins/tools.ts";
import { makePluginFixtureWritable } from "../../../tests/helpers/plugin-activation.ts";
import {
  readBundledPackageCatalog,
  catalogManifestMatches,
} from "../../../packages/runtime/src/plugins/catalog.ts";
import { parseControlValue } from "../../../packages/protocol/src/session-contract.ts";
import { isPluginHostJson } from "../../../packages/protocol/src/plugin-host-contract.ts";
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { WebConsumer, configuration, type Configuration } from "../src/consumer.ts";
const bytes = (tools: readonly SelectedPluginTool[]) =>
  tools.reduce((sum, tool) => sum + Buffer.byteLength(JSON.stringify(tool.entry.descriptor)), 0);

it("installed web tools enforce per-tool and destination consent, round trip, and disable to zero bytes", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-web-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const seen: string[] = [];
  const receivedHeaders: Record<string, string | string[] | undefined>[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url ?? "");
    receivedHeaders.push(req.headers);
    if (req.url?.startsWith("/search?")) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          results: [
            {
              url: "https://example.org/a",
              title: "Found",
              content: req.url.includes("q=large") ? "x".repeat(10000) : "An excerpt",
            },
          ],
        }),
      );
    } else if (req.url === "/redirect") {
      res.writeHead(302, { location: "/secret" });
      res.end("not followed");
    } else if (req.url === "/large") {
      res.setHeader("content-type", "text/plain");
      res.end("x".repeat(10000));
    } else {
      res.setHeader("content-type", "text/html");
      res.end("<style>hidden</style><h1>Visible &amp; useful</h1><script>hidden</script>");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  const url = `http://127.0.0.1:${address.port}/`;
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const consent = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const approvals: { capability: string; destination: string; tool: string }[] = [];
  let denyTool: string | undefined;
  let denyDestination: string | undefined = "search";
  const request: Parameters<typeof createPluginRuntime>[0]["consent"] = {
    enforcement: consent.enforcement,
    async request(target) {
      const selector = target.target.selector;
      approvals.push({
        capability: selector.capability,
        destination: selector.destinationId,
        tool: selector.targetId,
      });
      const allowed =
        selector.capability === "tool.invoke"
          ? selector.targetId !== denyTool
          : selector.destinationId !== denyDestination;
      const displayed = await consent.offers(target);
      await consent.decide(
        target.approvalId,
        target.target,
        {
          decision: allowed ? "allow-once" : "deny",
          offerId: displayed.defaultOfferId,
          expectedEpoch: displayed.epoch,
          revision: displayed.revision,
          highRiskConfirmed: true,
        },
        () => true,
      );
      return allowed;
    },
  };
  let configured: Configuration = {};
  let currentRevision = "config";
  const admittedProfile = () => {
    const profile = parseControlValue(
      Buffer.from(
        `${JSON.stringify({
          profileId: "profile",
          sections: {
            pluginConfiguration: {
              values: {
                hostSettings: [
                  {
                    origin: "local:sypi-search-fetch",
                    packageId: "search-fetch",
                    value: configured,
                  },
                ],
              },
            },
          },
        })}\n`,
      ),
    );
    if (!isPluginHostJson(profile)) throw new Error("Invalid admitted fixture JSON");
    return profile;
  };
  const runtime = createPluginRuntime({
    stateDirectory,
    workspaceDirectory: workspace,
    runtimeId: "runtime",
    purgeProfiles: () => ["profile"],
    profiles: () => [
      {
        profileId: "profile",
        configRevision: currentRevision,
        config: admittedProfile(),
        packages: [{ origin: "local:sypi-search-fetch", packageId: "search-fetch", enabled: true }],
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
    const destination = (id: string) =>
      runtime.destinations.setFromUser({
        id,
        url,
        urlPrefix: true,
        method: "GET",
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
        credentialReference: null,
      });
    const fetchDestination = destination("fetch");
    const searchDestination = destination("search");
    const manifest = JSON.parse(
      readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
    ) as PluginManifest;
    configured = {
      fetch: { destinationId: fetchDestination.id, destinationRevision: fetchDestination.revision },
      search: {
        destinationId: searchDestination.id,
        destinationRevision: searchDestination.revision,
        endpoint: `${url}search`,
      },
    };
    const catalogEntry = readBundledPackageCatalog().packages.find(
      (entry) => entry.id === manifest.identity.id,
    );
    if (!catalogEntry || !catalogManifestMatches(catalogEntry, manifest))
      throw new Error("Catalog manifest mismatch");
    const artifactPath = resolve(
      ".cache/catalog",
      `sypi-${catalogEntry.id}-${catalogEntry.version}.tgz`,
    );
    const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
    expect(sha256).toBe(catalogEntry.artifactSha256);
    const reviewed = await management.review("user", artifactPath, catalogEntry.artifactSha256);
    await management.approve("user", reviewed.reviewId, "profile");
    const generation = management.list().generation;
    const scope = {
      runtimeId: "runtime",
      profileId: "profile",
      historyId: "history",
      sessionId: "session",
      runId: "run",
      operationId: "op",
      generation,
      configRevision: "config",
    };
    const select = () =>
      selectPluginTools({
        dispatcher: runtime.dispatcher,
        selectors: ["web.fetch", "web.search"].map((contributionId) => ({
          origin: manifest.identity.origin,
          packageId: manifest.identity.id,
          contributionId,
        })),
        scope,
        owner: {
          identity: scope,
          profileId: "profile",
          configRevision: "config",
          submissionId: "submission",
          clientId: "user",
          admittedConfig: admittedProfile(),
          permissionCeiling: runtime.permissions("profile"),
        },
      });
    const enabled = select();
    // Later saved settings cannot redirect the already-selected admitted tools.
    currentRevision = "later-config";
    configured = { fetch: { destinationId: "later-unapproved", destinationRevision: "later" } };
    expect(enabled).toHaveLength(2);
    expect(bytes(enabled)).toBeGreaterThan(0);
    const fetch = enabled.find((tool) => tool.plugin.key.contributionId === "web.fetch");
    const search = enabled.find((tool) => tool.plugin.key.contributionId === "web.search");
    if (!fetch || !search) throw new Error("Installed tools missing");

    denyTool = "web.fetch";
    expect(await fetch.invoke({ url })).toMatchObject({ status: "cancelled" });
    expect(seen).toEqual([]);
    denyTool = undefined;
    const fetched = await fetch.invoke({ url });
    expect(fetched, JSON.stringify(management.list())).toMatchObject({
      status: "completed",
      output: {
        sourceUrl: url,
        text: "Visible & useful",
        truncated: false,
        contentType: "text/html",
      },
    });
    expect(seen).toEqual(["/"]);
    // The generic installation grant and an approved fetch destination cannot authorize search's destination.
    expect(await search.invoke({ query: "local query & more" })).toMatchObject({
      status: "failed",
    });
    expect(seen).toEqual(["/"]);
    expect(
      approvals.map((approval) => [approval.capability, approval.destination, approval.tool]),
    ).toEqual([
      ["tool.invoke", "none", "web.fetch"],
      ["tool.invoke", "none", "web.fetch"],
      ["network.request", "fetch", "network.request"],
      ["tool.invoke", "none", "web.search"],
      ["network.request", "search", "network.request"],
    ]);
    denyDestination = undefined;
    expect(await search.invoke({ query: "local query & more" })).toMatchObject({
      status: "completed",
      output: {
        results: [{ url: "https://example.org/a", title: "Found", text: "An excerpt" }],
        truncated: false,
      },
    });
    const searched = new URL(seen[1] ?? "", url);
    expect(searched.searchParams.get("q")).toBe("local query & more");
    expect(searched.searchParams.get("format")).toBe("json");
    expect(await fetch.invoke({ url: `${url}redirect` })).toEqual({ status: "failed" });
    expect(await fetch.invoke({ url: `${url}large` })).toMatchObject({
      status: "completed",
      output: { text: "x".repeat(4096), truncated: true },
    });
    expect(await fetch.invoke({ url: "http://127.0.0.2/private" })).toMatchObject({
      status: "failed",
    });
    expect(await search.invoke({ query: "large" })).toEqual({ status: "failed" });
    expect(seen).toEqual([
      "/",
      searched.pathname + searched.search,
      "/redirect",
      "/large",
      "/search?q=large&format=json",
    ]);
    for (const headers of receivedHeaders) {
      expect(headers["authorization"]).toBeUndefined();
      expect(headers["x-api-key"]).toBeUndefined();
      expect(headers["api-key"]).toBeUndefined();
      expect(headers["cookie"]).toBeUndefined();
    }
    await management.setEnabled(manifest.identity.origin, manifest.identity.id, "project", false);
    expect(select()).toEqual([]);
    expect(bytes(select())).toBe(0);
    expect(enabled.every((tool) => tool.catalogue.entries.length === 0)).toBe(true);
    expect(await fetch.invoke({ url })).toMatchObject({ status: "cancelled" });
    expect(seen).toHaveLength(5);
  } finally {
    await runtime.close();
    await journal.close();
    server.closeAllConnections();
    const closed = once(server, "close");
    server.close();
    await closed;
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
it("unconfigured search and unknown fetch options refuse before host effects", async () => {
  const requests: string[] = [];
  const request = (async (method: string) => {
    requests.push(method);
    throw new Error("Unexpected host effect");
  }) as ConstructorParameters<typeof WebConsumer>[1];
  const consumer = new WebConsumer("instance", request, {
    fetch: { destinationId: "fetch", destinationRevision: "revision" },
  });
  await expect(consumer.invoke("occurrence", "web.search", { query: "test" })).rejects.toThrow(
    Error,
  );
  await expect(
    consumer.invoke("occurrence", "web.fetch", { url: "https://example.org", browser: true }),
  ).rejects.toThrow(Error);
  await expect(
    consumer.invoke("occurrence", "web.fetch", { url: "https://example.org", browser: false }),
  ).rejects.toThrow(Error);
  expect(requests).toEqual([]);
});

it("packed core excludes the optional web package", () => {
  const entries: string[] = [];
  t({
    sync: true,
    file: resolve(import.meta.dirname, "../../../.cache/package/sypi-0.5.0.tgz"),
    onentry: (entry) => {
      entries.push(entry.path);
    },
  });
  expect(entries).toContain("package/dist/packages/runtime/src/plugins/backends/network.js");
  expect(entries.filter((entry) => /(?:^|\/)search-fetch\//u.test(entry))).toEqual([]);
});

it("unconfigured or malformed package settings refuse before any network effect", async () => {
  const requests: string[] = [];
  const request = (async (method: string) => {
    requests.push(method);
    throw new Error("Unexpected host effect");
  }) as ConstructorParameters<typeof WebConsumer>[1];
  const unconfigured = new WebConsumer("instance", request, configuration(null));
  await expect(
    unconfigured.invoke("occurrence", "web.fetch", { url: "https://example.org/" }),
  ).rejects.toThrow(Error);
  await expect(unconfigured.invoke("occurrence", "web.search", { query: "query" })).rejects.toThrow(
    Error,
  );
  expect(() =>
    configuration({
      fetch: {
        destinationId: "own",
        destinationRevision: "revision",
        authorization: "must-not-forward",
      },
    }),
  ).toThrow(Error);
  expect(() =>
    configuration({
      search: {
        destinationId: "own",
        destinationRevision: "revision",
        endpoint: "https://user:secret@example.org/",
      },
    }),
  ).toThrow(Error);
  expect(requests).toEqual([]);
});
