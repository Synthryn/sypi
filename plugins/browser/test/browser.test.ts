import { builtArtifact } from "../../../tests/helpers/built-artifact.ts";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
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
import { isPluginHostJson } from "../../../packages/protocol/src/plugin-host-guards.ts";
import type { PluginManifest } from "../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { BrowserConsumer, configuration } from "../src/consumer.ts";
import { BrowserSession } from "../src/session.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const ORIGIN = "local:sypi-browser";
const FIXTURE = fileURLToPath(new URL("./fixtures/fake-engine.mjs", import.meta.url));
const tool = (tools: readonly SelectedPluginTool[], name: string) => {
  const found = tools.find((item) => item.plugin.key.contributionId === `browser.${name}`);
  if (!found) throw new Error(`browser.${name} missing`);
  return found;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it("installed browser tools disclose the engine, consent per host, drive a fake DevTools engine and uninstall to nothing", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-browser-")));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const log = join(root, "engine.log");
  const launcher = join(root, "fake-chrome");
  writeFileSync(
    launcher,
    `#!/bin/sh\nexport FAKE_ENGINE_LOG='${log}'\nexec '${process.execPath}' '${FIXTURE}' "$@"\n`,
  );
  chmodSync(launcher, 0o755);
  const commands = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as {
                method: string;
                params?: Record<string, unknown>;
                pid?: number;
                args?: string[];
              },
          )
      : [];
  const calls = (method: string) => commands().filter((entry) => entry.method === method);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url ?? "");
    res.setHeader("content-type", "text/html");
    res.end("<h1>page</h1>");
  });
  server.listen(0);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No listener");
  const docsHost = `127.0.0.1:${address.port}`;
  const otherHost = `localhost:${address.port}`;
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  const consent = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const approvals: { capability: string; destination: string }[] = [];
  const denied = new Set<string>();
  const request: Parameters<typeof createPluginRuntime>[0]["consent"] = {
    enforcement: consent.enforcement,
    async request(target) {
      const selector = target.target.selector;
      approvals.push({
        capability: selector.capability,
        destination:
          selector.capability === "tool.invoke" ? selector.targetId : selector.destinationId,
      });
      const allowed = !denied.has(
        selector.capability === "tool.invoke" ? selector.targetId : selector.destinationId,
      );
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
  let configured: unknown = {};
  let revision = "config-0";
  let revisions = 0;
  const admittedProfile = () => {
    const profile = parseControlValue(
      Buffer.from(
        `${JSON.stringify({
          profileId: "profile",
          sections: {
            pluginConfiguration: {
              values: {
                hostSettings: [{ origin: ORIGIN, packageId: "browser", value: configured }],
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
        configRevision: revision,
        config: admittedProfile(),
        packages: [{ origin: ORIGIN, packageId: "browser", enabled: true }],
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
    const destination = (id: string, host: string) =>
      runtime.destinations.setFromUser({
        id,
        url: `http://${host}/`,
        urlPrefix: true,
        method: "GET",
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
        credentialReference: null,
      });
    const docs = destination("docs", docsHost);
    const other = destination("other", otherHost);
    const settings = (engine: string) => ({
      engine: { executable: engine },
      navigationTimeoutMs: 60_000,
      destinations: {
        [docsHost]: { destinationId: docs.id, destinationRevision: docs.revision },
        [otherHost]: { destinationId: other.id, destinationRevision: other.revision },
      },
    });
    const manifest = JSON.parse(
      readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
    ) as PluginManifest;
    const listed = readBundledPackageCatalog().packages.find((item) => item.id === "browser");
    if (!listed || !catalogManifestMatches(listed, manifest))
      throw new Error("Catalog manifest mismatch");
    const artifact = builtArtifact(resolve(".cache/catalog", `sypi-browser-${listed.version}.tgz`));
    expect(`sha256:${createHash("sha256").update(readFileSync(artifact)).digest("hex")}`).toBe(
      listed.artifactSha256,
    );

    const reviewed = await management.review("user", artifact, listed.artifactSha256);
    // The review is where the user learns which engine runs and that nothing is downloaded.
    const disclosed = JSON.stringify(reviewed.impact);
    expect(disclosed).toContain("Chromium-family browser");
    expect(disclosed).toContain("no browser is ever downloaded");
    expect(commands()).toEqual([]);
    await management.approve("user", reviewed.reviewId, "profile");
    expect(management.list().packages.map((item) => item.binding.manifest.identity.id)).toContain(
      "browser",
    );

    const generation = management.list().generation;
    const select = (value: unknown): readonly SelectedPluginTool[] => {
      configured = value;
      revision = `config-${++revisions}`;
      const scope = {
        runtimeId: "runtime",
        profileId: "profile",
        historyId: "history",
        sessionId: "session",
        runId: `run-${revision}`,
        operationId: "op",
        generation,
        configRevision: revision,
      };
      return selectPluginTools({
        dispatcher: runtime.dispatcher,
        selectors: [
          "open",
          "read",
          "screenshot",
          "har",
          "click",
          "type",
          "select",
          "scroll",
          "wait",
          "eval",
          "tabs",
          "close",
        ].map((name) => ({
          origin: ORIGIN,
          packageId: "browser",
          contributionId: `browser.${name}`,
        })),
        scope,
        owner: {
          identity: scope,
          profileId: "profile",
          configRevision: revision,
          submissionId: "submission",
          clientId: "user",
          admittedConfig: admittedProfile(),
          permissionCeiling: runtime.permissions({ profileId: "profile" }),
        },
      });
    };

    // No engine installed: refuses with the install hint, asks no consent and starts nothing.
    let tools = select(settings("/nonexistent/chrome"));
    expect(tools).toHaveLength(12);
    expect(await tool(tools, "open").invoke({ url: `http://${docsHost}/` })).toMatchObject({
      status: "failed",
      effects: "none",
      reason: expect.stringContaining("SyPi never downloads a browser"),
    });
    expect(approvals.filter((item) => item.capability === "network.request")).toEqual([]);
    expect(seen).toEqual([]);
    expect(commands()).toEqual([]);

    tools = select(settings(launcher));
    expect(await tool(tools, "read").invoke({})).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("No page is open"),
    });
    // A host the user has not configured is refused before any approval or engine.
    expect(await tool(tools, "open").invoke({ url: "http://unlisted.test/" })).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("unlisted.test is not configured"),
    });
    expect(commands()).toEqual([]);

    // Denying the destination refuses the visit: the engine never starts or navigates.
    denied.add("docs");
    expect(await tool(tools, "open").invoke({ url: `http://${docsHost}/first` })).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("not retried"),
    });
    expect(seen).toEqual([]);
    expect(commands()).toEqual([]);
    denied.delete("docs");

    const opened = await tool(tools, "open").invoke({ url: `http://${docsHost}/first#frag` });
    expect(opened).toMatchObject({
      status: "completed",
      output: {
        sourceUrl: `http://${docsHost}/first`,
        finalUrl: `http://${docsHost}/first`,
        title: "Fake Page",
        engine: "configured engine",
      },
    });
    expect(seen).toEqual(["/first"]);
    const launch = calls("launch")[0];
    expect(launch?.args).toEqual(
      expect.arrayContaining([
        "--headless=new",
        "--remote-debugging-port=0",
        "--disable-extensions",
      ]),
    );
    const profileDirectory =
      launch?.args?.find((arg) => arg.startsWith("--user-data-dir="))?.slice(16) ?? "";
    expect(existsSync(profileDirectory)).toBe(true);
    // The browser-wide pop-up gate and the tab's destination gate.
    expect(calls("Fetch.enable")).toHaveLength(2);

    expect(await tool(tools, "read").invoke({})).toMatchObject({
      status: "completed",
      output: {
        title: "Fake Page",
        contentType: "text/markdown",
        text: "# Fake\n\nHello [link](http://x.test/)",
        truncated: false,
        links: [{ text: "link", url: "http://x.test/" }],
      },
    });
    // eval is approved on every call; the second one is not covered by the first.
    const evals = () => approvals.filter((item) => item.destination === "browser.eval").length;
    expect(await tool(tools, "eval").invoke({ expression: "1" })).toMatchObject({
      status: "completed",
    });
    expect(await tool(tools, "eval").invoke({ expression: "1" })).toMatchObject({
      status: "completed",
    });
    expect(evals()).toBe(2);
    // The shot is re-encoded smaller until it fits one result.
    expect(await tool(tools, "screenshot").invoke({ fullPage: true })).toMatchObject({
      status: "completed",
      output: {
        type: "image",
        mimeType: "image/jpeg",
        data: "/9j/4AAQ",
        sourceUrl: `http://${docsHost}/first`,
      },
    });
    expect(calls("Page.captureScreenshot").map((entry) => entry.params?.["quality"])).toEqual([
      80, 55,
    ]);
    expect(calls("Page.captureScreenshot")[0]?.params?.["clip"]).toMatchObject({ height: 2000 });

    const har = await tool(tools, "har").invoke({ name: "visit" });
    expect(har).toMatchObject({
      status: "completed",
      output: { path: ".sypi/har/visit.har", entries: 1, sourceUrl: `http://${docsHost}/first` },
    });
    expect(statSync(join(workspace, ".sypi/har/visit.har")).mode & 0o777).toBe(0o600);
    const archive = JSON.parse(readFileSync(join(workspace, ".sypi/har/visit.har"), "utf8"));
    expect(archive.log.entries).toHaveLength(1);
    expect(archive.log.entries[0].request.url).toBe(`http://${docsHost}/first`);
    expect(archive.log.entries[0].response).toMatchObject({ status: 200, content: { size: 321 } });
    const secrets = JSON.stringify(archive.log.entries[0]);
    expect(secrets).toContain("[redacted]");
    expect(secrets).not.toContain("secret=1");
    expect(secrets).not.toContain("s=1");
    expect(await tool(tools, "har").invoke({ name: "visit" })).toMatchObject({ status: "failed" });

    // A redirect to another host asks again; denial blocks the load, approval lets it through.
    denied.add("other");
    // A started navigation has unknown effects, so the host reports it as unknown, not failed.
    expect(await tool(tools, "open").invoke({ url: `http://${docsHost}/hop` })).toMatchObject({
      status: "unknown",
      reason: expect.stringContaining("not approved"),
    });
    expect(calls("Fetch.failRequest")).toHaveLength(1);
    expect(approvals.filter((item) => item.destination === "other")).toHaveLength(1);
    denied.delete("other");
    expect(await tool(tools, "open").invoke({ url: `http://${docsHost}/hop` })).toMatchObject({
      status: "completed",
    });
    expect(calls("Fetch.continueRequest")).toHaveLength(1);
    expect(seen).toEqual(["/first", "/hop", "/hop", "/landed"]);
    // One engine serves every visit.
    expect(calls("launch")).toHaveLength(1);

    expect(await tool(tools, "close").invoke({})).toMatchObject({
      status: "completed",
      output: { closed: true },
    });
    await eventually(() => expect(alive(launch?.pid ?? 0)).toBe(false));
    expect(existsSync(profileDirectory)).toBe(false);
    expect(await tool(tools, "read").invoke({})).toMatchObject({ status: "failed" });

    // Uninstalling stops a running engine with the plugin and removes every tool.
    await tool(tools, "open").invoke({ url: `http://${docsHost}/again` });
    const pid = calls("launch")[1]?.pid ?? 0;
    expect(alive(pid)).toBe(true);
    await management.remove(ORIGIN, "browser", "cancel", true);
    expect(
      management.list().packages.map((item) => item.binding.manifest.identity.id),
    ).not.toContain("browser");
    await eventually(() => expect(alive(pid)).toBe(false));
    expect(select(settings(launcher))).toEqual([]);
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
});

it("package settings and inputs are validated before any host effect", async () => {
  expect(() => configuration({ destinations: { "a.test": { destinationId: "x" } } })).toThrow(
    Error,
  );
  expect(() => configuration({ engine: { executable: "relative/chrome" } })).toThrow(Error);
  expect(() => configuration({ navigationTimeoutMs: 5 })).toThrow(Error);
  expect(() => configuration({ extra: true })).toThrow(Error);
  expect(() => configuration({ maxTabs: 17 })).toThrow(Error);
  expect(() => configuration({ idleCloseMinutes: 241 })).toThrow(Error);
  expect(() => configuration({ screenshotQuality: 10 })).toThrow(Error);
  expect(() => configuration({ headless: "no" })).toThrow(Error);
  expect(configuration({ headless: false, maxTabs: 3 })).toMatchObject({
    headless: false,
    maxTabs: 3,
    idleCloseMinutes: 0,
    screenshotQuality: 80,
  });
  expect(configuration(null).destinations).toEqual({});
  const requests: string[] = [];
  const request = (async (method: string) => {
    requests.push(method);
    throw new Error("Unexpected host effect");
  }) as ConstructorParameters<typeof BrowserConsumer>[1];
  const consumer = new BrowserConsumer(
    "instance",
    request,
    configuration(null),
    new BrowserSession(1000),
    undefined,
  );
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:pw@a.test/",
    "nonsense",
  ])
    await expect(consumer.invoke("occurrence", "browser.open", { url })).rejects.toThrow(Error);
  await expect(
    consumer.invoke("occurrence", "browser.open", { url: "https://a.test/", extra: 1 }),
  ).rejects.toThrow(Error);
  await expect(consumer.invoke("occurrence", "browser.har", { name: "../escape" })).rejects.toThrow(
    Error,
  );
  expect(requests).toEqual([]);
});
