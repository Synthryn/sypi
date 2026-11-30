// OpenTelemetry export end to end: the guided "Connect an HTTP API" form (a POST destination and a Bearer
// key the host adds), the plugin's panel and Test connection, three scripted turns (an edit, a created file,
// a read, every approval allowed) exported as one trace each with model request, tool and approval spans plus
// cumulative token / cost / tool-call counters, and what the fake collector received: the key as `Bearer`,
// set by the host, no prompt, file text or path anywhere in a body. Then the collector goes away: the next
// turn still ends, the panel shows the failure and the queued spans. Captures at desktop and phone sizes.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  spawnHelper,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const TOKEN = "otlp-qualify-key-1234";
const BEFORE = "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n";
const AFTER = `${BEFORE}\nexport function farewell(name: string): string {\n  return \`Goodbye, \${name}!\`;\n}\n`;
const revision = `sha256:${createHash("sha256").update(BEFORE).digest("hex")}`;

export const scripts = {
  "add a farewell": {
    steps: [
      { tool: "edit", args: { path: "greet.ts", expectedRevision: revision, replacement: AFTER } },
    ],
    final: "Added farewell.",
  },
  "write the notes": {
    steps: [
      {
        tool: "write",
        args: {
          path: "NOTES.md",
          mode: "create",
          expectedRevision: "target-absent",
          content: "# Notes\n\n- farewell added\n",
        },
      },
    ],
    final: "Wrote the notes.",
  },
  "read the greeting": {
    steps: [{ tool: "read", args: { path: "greet.ts" } }],
    final: "It greets by name.",
  },
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

const panelText = async ({ plugins }) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "otel",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
};

/** The requests the fake collector logged, parsed. */
const requests = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => / POST \//u.test(line))
    .map((line) => {
      const [head, body] = line.split(" body=");
      return { head, body: body === "-" ? null : JSON.parse(body) };
    });
const spansOf = (list) =>
  list.flatMap((r) =>
    (r.body?.resourceSpans ?? []).flatMap((rs) => rs.scopeSpans.flatMap((s) => s.spans)),
  );

export async function otel({ run, out, model, log }) {
  const port = await freePort();
  const file = join(out, "otlp-requests.log");
  writeFileSync(file, "");
  const fake = await spawnHelper(
    "fake-otlp.mjs",
    { QUALIFY_OTLP_PORT: String(port), QUALIFY_OTLP_LOG: file },
    "fake otlp up",
    ["--experimental-strip-types", "--no-warnings"],
  );
  let stopped = false;
  const stop = () => {
    stopped = true;
    fake.stop();
  };
  const shot = (name, options) => log(capture(run, join(out, name), { settle: 3, ...options }));
  try {
    const client = await connect(run.state);
    await useFakeModel(client, model);
    await installPlugin(client, "otel");
    log("plugin installed");
    // What the guided "Connect an HTTP API" form does, through the same peer calls (the form's own
    // profile reads race with the runtime's here and report "profile reply superseded"): one consented
    // destination per method at the collector's address, the key as a Bearer credential the host
    // adds, and the destinations listed in the package settings next to the settings under test.
    const { peer, profileId } = client;
    const base = `http://127.0.0.1:${port}/`;
    let listing = [];
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"])
      listing = await peer.setNetworkDestination({
        id: `http-otel-${method.toLowerCase()}`,
        url: base,
        method,
        urlPrefix: true,
        allowPrivateAddresses: true,
        loopbackDevelopment: true,
        credentialReference: "http-otel",
        returnCredentialedResponseBody: true,
      });
    await peer.setNetworkCredential("http-otel", TOKEN, "Bearer");
    await peer.loadDraft(profileId);
    await peer.openProfileEditor(profileId);
    await peer.setPluginSettings(
      profileId,
      [
        {
          origin: "local:sypi-otel",
          packageId: "otel",
          value: {
            serviceName: "sypi-qualify",
            resourceAttributes: "team=qualify,env=test",
            destinations: ["get", "post", "put", "patch", "delete"].map((method) => {
              const found = listing.find((entry) => entry.id === `http-otel-${method}`);
              return {
                destinationId: found.id,
                destinationRevision: found.revision,
                method: found.method,
                url: base,
              };
            }),
          },
        },
      ],
      peer.getProfileEditorState(profileId)?.guard,
    );
    check("the package settings were saved", (await peer.saveDraft(profileId)).status === "saved");
    await pluginCommand(client, "otel");
    shot("otel-1-panel-150x44.png", { cols: 150, rows: 44, cellsOnly: true });

    await viewAction(
      client,
      await until("Test connection", () => findAction(client, "otel", /^test$/u)),
      { kind: "press" },
    );
    const tested = await until("the test span", async () => {
      const seen = requests(file).filter((r) =>
        spansOf([r]).some((s) => s.name === "sypi.connection.test"),
      );
      return seen.length > 0 ? seen : undefined;
    });
    check(
      "Test connection sent one test span carrying the key as Bearer",
      tested.length === 1 && tested[0].head.includes("authorization=Bearer otl..."),
    );

    writeFileSync(join(run.workspace, "greet.ts"), BEFORE);
    const approving = autoApprove(client);
    await sendMessage(client, "add a farewell please");
    await sendMessage(client, "write the notes please");
    await sendMessage(client, "read the greeting please");
    approving();
    await until("three exported runs", () =>
      spansOf(requests(file)).filter((s) => s.name === "sypi.run").length >= 3 ? true : undefined,
    );
    await viewAction(
      client,
      await until("Refresh", () => findAction(client, "otel", /^refresh$/u)),
      { kind: "press" },
    );
    await until("the status", async () =>
      (await panelText(client)).includes("Exported:") ? true : undefined,
    );
    shot("otel-2-panel-150x44.png", { cols: 150, rows: 44, cellsOnly: true });
    shot("otel-3-panel-45x60.png", { cols: 45, rows: 60, cellsOnly: true });

    const all = requests(file);
    const spans = spansOf(all);
    const roots = spans.filter((s) => s.name === "sypi.run");
    check(
      "every run is one trace: a root and children that point at it",
      roots.length >= 3 &&
        roots.every((root) =>
          spans
            .filter((s) => s.traceId === root.traceId && s.spanId !== root.spanId)
            .every((s) => s.parentSpanId === root.spanId),
        ),
    );
    check(
      "model requests carry provider, tokens and latency",
      spans.some(
        (s) =>
          s.name === "sypi.model.request" &&
          s.attributes.some((a) => a.key === "gen_ai.system") &&
          s.attributes.some((a) => a.key === "gen_ai.usage.input_tokens") &&
          s.attributes.some((a) => a.key === "sypi.model.latency_ms"),
      ),
    );
    check(
      "tools are spans without their kind (names are off by default) and approvals have a wait",
      spans.filter((s) => s.name === "sypi.tool").length >= 3 &&
        spans.some(
          (s) =>
            s.name === "sypi.approval" &&
            s.attributes.some((a) => a.key === "sypi.approval.wait_ms"),
        ),
    );
    const metrics = all.flatMap((r) => r.body?.resourceMetrics ?? []);
    check(
      "counters for tokens, model requests and tool calls were exported",
      ["sypi.tokens", "sypi.model.requests", "sypi.tool.calls"].every((name) =>
        metrics.some((m) =>
          m.scopeMetrics.some((s) => s.metrics.some((metric) => metric.name === name)),
        ),
      ),
    );
    check(
      "resource attributes and the service name came from the settings",
      all.some(
        (r) =>
          JSON.stringify(r.body).includes('"sypi-qualify"') &&
          JSON.stringify(r.body).includes('"qualify"'),
      ),
    );
    check(
      "every request carried the stored key as Bearer, set by the host, and the package's User-Agent",
      all.length > 0 &&
        all.every(
          (r) => r.head.includes("authorization=Bearer otl...") && r.head.includes("ua=sypi-otel"),
        ),
    );
    check(
      "no prompt, file text, path, command or tool kind reached the collector",
      !/add a farewell|write the notes|read the greeting|Goodbye|farewell|NOTES\.md|greet\.ts|"edit"|"write"|"read"/u.test(
        all.map((r) => JSON.stringify(r.body)).join("\n"),
      ),
    );
    check(
      "the key never reached the model",
      !(await transcript(client)).some((entry) => String(entry.content).includes("otlp-qualify")),
    );

    // The collector goes away: the turn still ends, the spans wait and the failure is counted.
    stop();
    await sleep(300);
    const again = autoApprove(client);
    await sendMessage(client, "read the greeting please");
    again();
    // The panel shows what it drew at the last press, and the run's export finishes after the turn ends.
    let seen = "";
    const down = await until("the failure in the panel", async () => {
      await viewAction(
        client,
        await until("Refresh", () => findAction(client, "otel", /^refresh$/u)),
        { kind: "press" },
      );
      await sleep(400);
      seen = await panelText(client);
      return /failed/u.test(seen) && /Queued: [1-9]/u.test(seen) ? seen : undefined;
    }).catch((error) => {
      log(`panel: ${seen}`);
      throw error;
    });
    check(
      "with the collector down the panel shows the failure and the queued spans",
      Boolean(down),
    );
    shot("otel-4-down-150x44.png", { cols: 150, rows: 44, cellsOnly: true });
    shot("otel-5-down-45x60.png", { cols: 45, rows: 60, cellsOnly: true });
    log(`approvals: ${JSON.stringify(client.approvals)}`);
  } finally {
    if (!stopped) fake.stop();
  }
}
