// docs-lookup end to end on the real runtime: a workspace with an installed npm package (zod, local
// README and types), an npm package that is not installed (ms) and a crate pinned in Cargo.lock
// (quartz). The registries are mirrors on a fake server (package settings `registries`), reached through
// destinations the guided "Connect an HTTP API" form creates. Local docs answer with no request; the
// uninstalled ones come from the registry once and from the cache the second time; /docs shows the
// open package with its sections.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import {
  capture,
  check,
  connect,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  spawnHelper,
  transcript,
  useFakeModel,
} from "./lib.mjs";

const FILES = {
  "package.json": JSON.stringify({ dependencies: { zod: "^3.22.0", ms: "2.1.3" } }),
  "node_modules/zod/package.json": JSON.stringify({
    name: "zod",
    version: "3.22.4",
    types: "./index.d.ts",
  }),
  "node_modules/zod/README.md":
    "# Zod\n\nSchema validation.\n\n## Installation\n\nRun `npm install zod`.\n\n## Parsing data\n\nCall `schema.parse(value)` to validate a value. It throws a ZodError on failure.\n",
  "node_modules/zod/index.d.ts":
    "/** Parses a value with a schema. */\nexport declare function parse<T>(schema: Schema<T>, value: unknown): T;\n/** A schema describing data. */\nexport interface Schema<T> {\n  parse(value: unknown): T;\n}\n",
  "Cargo.toml": '[package]\nname = "app"\n\n[dependencies]\nquartz = "1"\n',
  "Cargo.lock": '[[package]]\nname = "quartz"\nversion = "0.9.1"\n',
};

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
// The scripts and the settings name the mirror's address, so its port is chosen when this module loads.
const PORT = await freePort();
const call = (tool, args) => ({ tool, args });
export const scripts = {
  "which zod is installed": call("docs.resolve", { package: "zod" }),
  "search the zod docs": call("docs.search", { package: "zod", query: "validate throws" }),
  "read the zod parsing section": call("docs.read", {
    package: "zod",
    section: "readme/parsing-data",
  }),
  "search the ms docs": call("docs.search", { package: "ms", query: "milliseconds" }),
  "search the ms docs again": call("docs.search", { package: "ms", query: "words" }),
  "read the quartz spawning section": call("docs.read", {
    package: "quartz",
    section: "docsrs/spawning",
  }),
};

export async function docsLookup({ run, out, model, log }) {
  const requests = join(out, "registry-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-registry.mjs",
    { QUALIFY_REGISTRY_PORT: String(PORT), QUALIFY_REGISTRY_LOG: requests },
    "fake registry up",
  );
  try {
    await scenario({ run, out, model, log, requests });
  } finally {
    await fake.stop();
  }
}

const source = (result) => result.meta?.find((m) => m.key === "Source")?.value;

async function scenario({ run, out, model, log, requests }) {
  const shot = (name, options) =>
    log(capture(run, join(out, name), { settle: 3, rows: 54, cellsOnly: true, ...options }));
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(run.workspace, name)), { recursive: true });
    writeFileSync(join(run.workspace, name), text);
  }
  const client = await connect(run.state);
  await useFakeModel(client, model);
  // Package settings go through the profile editor, as the Plugins settings page does: the registries
  // are the fake server's mirrors; the guided form then adds the destinations and keeps them.
  const base = `http://127.0.0.1:${PORT}/`;
  await client.peer.openProfileEditor(client.profileId);
  const guard = client.peer.getProfileEditorState(client.profileId)?.guard;
  await client.peer.setPluginSettings(
    client.profileId,
    [
      {
        origin: "local:sypi-docs-lookup",
        packageId: "docs-lookup",
        value: {
          registries: {
            npm: `${base}npm/`,
            files: `${base}files/`,
            docsrs: `${base}docsrs/`,
            pypi: `${base}pypi/`,
            go: `${base}go/`,
          },
        },
      },
    ],
    guard,
  );
  await client.peer.saveProfileEditor(
    client.profileId,
    client.peer.getProfileEditorState(client.profileId).guard,
  );
  await installPlugin(client, "docs-lookup");
  log("plugin installed");
  // Checkpoint 1: the guided form, typed as a person would: address, name, no token, then Connect.
  shot("docs-1-setup.png", {
    keys: ["\x10", "Connect an HTTP API", "\r", base, "\t", "mirror", "\t", "\t", "\t", "\r"],
    settle: 2.5,
    timeout: 90,
  });
  for (const prompt of [
    "which zod is installed",
    "search the zod docs",
    "read the zod parsing section",
  ])
    await sendMessage(client, prompt);
  const before = readFileSync(requests, "utf8");
  await sendMessage(client, "search the ms docs");
  await sendMessage(client, "search the ms docs again");
  await sendMessage(client, "read the quartz spawning section");
  const served = readFileSync(requests, "utf8");
  log(`registry log:\n${served}`);
  // A tool row's content is the result JSON the model received.
  const rows = (await transcript(client)).filter((entry) => entry.kind === "tool");
  log(`tool results:\n${rows.map((entry) => entry.content.slice(0, 300)).join("\n")}`);
  const results = rows.flatMap((entry) => {
    try {
      return [JSON.parse(entry.content)];
    } catch {
      return [];
    }
  });
  check("the zod lookups made no registry request", before === "");
  check(
    "docs.resolve says zod 3.22.4 is installed with local docs",
    results.some((r) => r.summary === "zod 3.22.4 (npm): installed, documentation in local files"),
  );
  check(
    "the search answers from local files and finds the parsing section first",
    results.some(
      (r) =>
        r.type === "docs-search" &&
        source(r) === "local files" &&
        r.rows?.[0]?.[0] === "readme/parsing-data",
    ),
  );
  check(
    "reading the section returns its text",
    results.some((r) => r.type === "docs-section" && r.text?.includes("schema.parse(value)")),
  );
  check(
    "the uninstalled package came from the registry at the pinned version, once",
    served.split("\n").filter((line) => line === "GET /npm/ms/2.1.3").length === 1 &&
      served.includes("GET /files/ms@2.1.3/README.md") &&
      served.includes("GET /files/ms@2.1.3/index.d.ts"),
  );
  check(
    "the second ms search came from the cache",
    results.some((r) => r.type === "docs-search" && source(r) === "registry (cached)") &&
      results.some((r) => r.type === "docs-search" && source(r) === "registry"),
  );
  check(
    "the crate's docs.rs page became sections, the lock file's version used",
    served.includes("GET /docsrs/quartz/0.9.1/quartz/") &&
      results.some((r) => r.type === "docs-section" && r.text?.includes("quartz::spawn")),
  );
  // The panel last: the checks above are already recorded if it cannot be shown.
  await pluginCommand(client, "docs", "zod");
  await sleep(2500);
  shot("docs-2-panel.png", { settle: 2.5, timeout: 25 });
}
