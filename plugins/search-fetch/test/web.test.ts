import { mkdtempSync, mkdirSync, realpathSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { t } from "tar";
import { WebConsumer, declarations, type Request } from "../src/consumer.ts";
import { NetworkRequestBackend } from "../../../packages/runtime/src/plugins/backends/network.ts";
import { PrivateNetworkDestinations } from "../../../packages/runtime/src/plugins/backends/destinations.ts";
import {
  PluginEffectLedger,
  type EffectOccurrenceInput,
} from "../../../packages/runtime/src/plugins/effects.ts";
import {
  ContributionRegistry,
  captureContributionToolMetadata,
} from "../../../packages/runtime/src/plugins/contribution-registry.ts";
import { validatePluginManifestGraph } from "../../../packages/runtime/src/plugins/manifest.ts";
import type { ContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
const mode: ContributionMode = {
  protocol: { major: 1, minor: 1 },
  features: ["contribution.registry.v1", "contribution.portable.v1"],
  interactions: ["text"],
  limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
};
const pkg = {
  origin: "local:sypi-search-fetch",
  id: "search-fetch",
  digest: "sha256-reviewed",
  version: { major: 0, minor: 1, patch: 0 },
};
it("fetch and configured search require host consent and use bounded local HTTP round trips", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-web-")));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url ?? "");
    if (req.url?.startsWith("/search?")) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          results: [{ url: "https://example.org/a", title: "Found", content: "An excerpt" }],
        }),
      );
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
  const destinations = new PrivateNetworkDestinations(join(root, "private"), workspace);
  const destination = destinations.setFromUser({
    id: "web",
    url,
    urlPrefix: true,
    method: "GET",
    allowPrivateAddresses: true,
    loopbackDevelopment: true,
    credentialReference: null,
  });
  let allowed = false;
  const ledger = new PluginEffectLedger(
    { current: () => ({ allowed, epoch: 0 }) },
    { "network.request": new NetworkRequestBackend(destinations, async () => ({})) },
  );
  const occurrence: EffectOccurrenceInput = {
    instance: {
      runtimeId: "runtime",
      instanceId: "instance",
      profileId: "profile",
      generation: "generation",
      configRevision: "config",
      stateNamespace: "web",
      package: pkg,
    },
    purpose: "invocation",
    admittedConfig: {},
    registryLease: "lease",
    operationId: "operation",
    runId: "run",
    permissionMode: "declared",
    requestedCapabilities: ["network.request"],
    permissionCeiling: ["network.request"],
    deadline: performance.now() + 10000,
  };
  const request: Request = async (method, params) => {
    if (method === "host.effect.admit") return ledger.admit(params as never) as never;
    if (method === "host.effect.execute") return (await ledger.execute(params as never)) as never;
    throw new Error("Unexpected method");
  };
  const ref = { destinationId: destination.id, destinationRevision: destination.revision };
  const consumer = new WebConsumer("instance", request, {
    fetch: ref,
    search: { ...ref, endpoint: `${url}search` },
  });
  try {
    await expect(consumer.invoke(ledger.issue(occurrence), "web.fetch", { url })).rejects.toThrow(
      "not-authorized",
    );
    expect(seen).toEqual([]);
    allowed = true;
    expect(await consumer.invoke(ledger.issue(occurrence), "web.fetch", { url })).toEqual({
      sourceUrl: url,
      text: "Visible & useful",
      truncated: false,
      contentType: "text/html",
    });
    expect(
      await consumer.invoke(ledger.issue(occurrence), "web.search", {
        query: "local query & more",
      }),
    ).toMatchObject({
      results: [{ url: "https://example.org/a", title: "Found", text: "An excerpt" }],
      truncated: false,
    });
    expect(seen[1]).toBeTypeOf("string");
    const searched = new URL(seen[1] ?? "", url);
    expect(searched.searchParams.get("q")).toBe("local query & more");
    expect(searched.searchParams.get("format")).toBe("json");
    await expect(
      consumer.invoke(ledger.issue(occurrence), "web.fetch", { url, browser: true }),
    ).rejects.toThrow("unsupported capability");
    const noProvider = new WebConsumer("instance", request, { fetch: ref });
    await expect(
      noProvider.invoke(ledger.issue(occurrence), "web.search", { query: "test" }),
    ).rejects.toThrow("no default provider");
    expect(seen).toHaveLength(2);
  } finally {
    server.closeAllConnections();
    const closed = once(server, "close");
    server.close();
    await closed;
    rmSync(root, { recursive: true, force: true });
  }
});
it("disabled web registrations contribute zero model schema and prompt bytes beside enabled control", () => {
  const registry = new ContributionRegistry("web", mode);
  const owner = { instanceId: "instance", generation: "generation", package: pkg };
  const described = registry.describe(owner, declarations, {
    instanceId: "instance",
    expectedRegistryRevision: registry.revision,
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  expect(described.status).toBe("described");
  const scope = {
    runtimeId: "runtime",
    profileId: "profile",
    historyId: "history",
    sessionId: "session",
    runId: "run",
    operationId: "op",
    generation: "generation",
    configRevision: "config",
  };
  const policy = { revision: "policy", maxBytes: 64, maxTools: 32 };
  const enabled = captureContributionToolMetadata("enabled", scope, policy, registry.discover());
  expect(enabled?.bindings).toHaveLength(2);
  expect(Buffer.byteLength(JSON.stringify(enabled?.bindings))).toBeGreaterThan(0);
  registry.detachOwner(owner);
  const disabled = captureContributionToolMetadata("disabled", scope, policy, registry.discover());
  expect(disabled?.bindings).toEqual([]);
  expect(
    disabled?.bindings.reduce(
      (sum, binding) =>
        sum +
        Buffer.byteLength(JSON.stringify(binding.inputSchema)) +
        Buffer.byteLength(binding.description),
      0,
    ),
  ).toBe(0);
});
it("packed core excludes the optional web package and its manifest is installable", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
  );
  expect(validatePluginManifestGraph([manifest], [manifest.identity])).toMatchObject({
    status: "accepted",
  });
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
