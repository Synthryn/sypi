#!/usr/bin/env node
// `node scripts/qualify/run.mjs <scenario> [--out <dir>]` (scenarios: the keys of SCENARIOS below):
// headless end-to-end qualification with a scripted model, auto-approved plugin requests and
// screenshots at checkpoints only. Build and pack first (`pnpm run build`; in the plugin:
// `pnpm run build && pnpm run pack`).
import { mkdirSync } from "node:fs";
import * as astSearch from "./ast-search.mjs";
import * as codeIntel from "./code-intel.mjs";
import * as evalKernel from "./eval-kernel.mjs";
import * as failureCards from "./failure-cards.mjs";
import * as fixtureSurfaces from "./fixture-surfaces.mjs";
import * as forgejo from "./forgejo.mjs";
import * as leftovers from "./leftovers.mjs";
import * as plan from "./plan.mjs";
import * as pluginPanels from "./plugin-panels.mjs";
import * as readerFormats from "./reader-formats.mjs";
import * as sshHosts from "./ssh-hosts.mjs";
import * as stats from "./stats.mjs";
import * as transcriptGroup from "./transcript-group.mjs";
import * as transcriptOrder from "./transcript-order.mjs";
import { failures, freeLoopbackProvider, spawnHelper, startRuntime } from "./lib.mjs";

const SCENARIOS = {
  "ast-search": { run: astSearch.astSearch, scripts: astSearch.scripts },
  "code-intel": { run: codeIntel.codeIntel, scripts: codeIntel.scripts },
  "failure-cards": {
    run: failureCards.failureCards,
    scripts: failureCards.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "fixture-surfaces": { run: fixtureSurfaces.fixtureSurfaces, scripts: fixtureSurfaces.scripts },
  forgejo: { run: forgejo.forgejo, scripts: forgejo.scripts },
  "ssh-hosts": { run: sshHosts.sshHosts, scripts: sshHosts.scripts },
  "eval-kernel": { run: evalKernel.evalKernel, scripts: evalKernel.scripts },
  "reader-formats": { run: readerFormats.readerFormats, scripts: readerFormats.scripts },
  leftovers: { run: leftovers.leftovers, scripts: leftovers.scripts },
  "plugin-panels": { run: pluginPanels.pluginPanels, scripts: pluginPanels.scripts },
  plan: { run: plan.plan, scripts: plan.scripts },
  stats: { run: stats.stats, scripts: stats.scripts },
  "transcript-order": {
    run: transcriptOrder.transcriptOrder,
    scripts: transcriptOrder.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "transcript-group": {
    run: transcriptGroup.transcriptGroup,
    scripts: transcriptGroup.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
};
const name = process.argv[2];
const flag = process.argv.indexOf("--out");
const out = flag > 0 ? process.argv[flag + 1] : `/private/tmp/qualify/${name}`;
if (SCENARIOS[name] === undefined) {
  console.error(`usage: run.mjs <${Object.keys(SCENARIOS).join("|")}> [--out <dir>]`);
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const log = (line) => console.log(`[qualify] ${line}`);

const provider = await freeLoopbackProvider();
const fake = await spawnHelper(
  "fake-model.mjs",
  {
    QUALIFY_SCRIPTS: JSON.stringify(SCENARIOS[name].scripts),
    QUALIFY_MODEL_PORT: String(provider.port),
  },
  "fake model on",
);
const run = await startRuntime(`${out}/run`, SCENARIOS[name].runtimeArgs);
let failed = false;
try {
  await SCENARIOS[name].run({ run, out, model: provider, log, fakeModel: fake });
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  run.stop();
  fake.stop();
}
process.exit(failed || failures.length > 0 ? 1 : 0);
