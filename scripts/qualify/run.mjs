#!/usr/bin/env node
// `node scripts/qualify/run.mjs <scenario> [--out <dir>]` (scenarios: the keys of SCENARIOS below):
// headless end-to-end qualification with a scripted model, auto-approved plugin requests and
// screenshots at checkpoints only. Build and pack first (`pnpm run build`; in the plugin:
// `pnpm run build && pnpm run pack`).
import { mkdirSync } from "node:fs";
import * as a11yAuditScenario from "./a11y-audit.mjs";
import * as apiMock from "./api-mock.mjs";
import * as astSearch from "./ast-search.mjs";
import * as checkpointsScenario from "./checkpoints.mjs";
import * as autoFormat from "./auto-format.mjs";
import * as codeIntel from "./code-intel.mjs";
import * as costGuardScenario from "./cost-guard.mjs";
import * as containers from "./containers.mjs";
import * as coverageScenario from "./coverage.mjs";
import * as database from "./database.mjs";
import * as dbMigrations from "./db-migrations.mjs";
import * as debuggerScenario from "./debugger.mjs";
import * as depUpdates from "./dep-updates.mjs";
import * as diagramsScenario from "./diagrams.mjs";
import * as docsLookup from "./docs-lookup.mjs";
import * as docsPreview from "./docs-preview.mjs";
import * as editCard from "./edit-card.mjs";
import * as evalKernel from "./eval-kernel.mjs";
import * as failureCards from "./failure-cards.mjs";
import * as fixtureSurfaces from "./fixture-surfaces.mjs";
import * as fileExplorer from "./file-explorer.mjs";
import * as forgejo from "./forgejo.mjs";
import * as github from "./github.mjs";
import * as graphqlScenario from "./graphql.mjs";
import * as httpClient from "./http-client.mjs";
import * as envDoctor from "./env-doctor.mjs";
import * as envFiles from "./env-files.mjs";
import * as dataExplorer from "./data-explorer.mjs";
import * as searchReplace from "./search-replace.mjs";
import * as errorTracker from "./error-tracker.mjs";
import * as i18n from "./i18n.mjs";
import * as init from "./init.mjs";
import * as cloud from "./cloud.mjs";
import * as revertScenario from "./revert.mjs";
import * as kubernetes from "./kubernetes.mjs";
import * as experiments from "./experiments.mjs";
import * as leftovers from "./leftovers.mjs";
import * as licenses from "./licenses.mjs";
import * as linear from "./linear.mjs";
import * as slackScenario from "./slack.mjs";
import * as notionScenario from "./notion.mjs";
import * as confluenceScenario from "./confluence.mjs";
import * as discordScenario from "./discord.mjs";
import * as gitlabScenario from "./gitlab.mjs";
import * as bitbucketScenario from "./bitbucket.mjs";
import * as incidentsScenario from "./incidents.mjs";
import * as asanaScenario from "./asana.mjs";
import * as clickupScenario from "./clickup.mjs";
import * as todoistScenario from "./todoist.mjs";
import * as airtableScenario from "./airtable.mjs";
import * as localModels from "./local-models.mjs";
import * as logTail from "./log-tail.mjs";
import * as logsSearch from "./logs-search.mjs";
import * as notebook from "./notebook.mjs";
import * as openapiScenario from "./openapi.mjs";
import * as outputStyles from "./output-styles.mjs";
import * as plan from "./plan.mjs";
import * as plane from "./plane.mjs";
import * as pluginPanels from "./plugin-panels.mjs";
import * as depGraph from "./dep-graph.mjs";
import * as bundleSize from "./bundle-size.mjs";
import * as codeMetrics from "./code-metrics.mjs";
import * as gitGraph from "./git-graph.mjs";
import * as profilerScenario from "./profiler.mjs";
import * as benchmarksScenario from "./benchmarks.mjs";
import * as webPreviewScenario from "./web-preview.mjs";
import * as portManager from "./port-manager.mjs";
import * as readerFormats from "./reader-formats.mjs";
import * as releaseNotes from "./release-notes.mjs";
import * as researchScenario from "./research.mjs";
import * as review from "./review.mjs";
import * as screenshotScenario from "./screenshot.mjs";
import * as secretsScan from "./secrets-scan.mjs";
import * as securityScan from "./security-scan.mjs";
import * as shellHooks from "./shell-hooks.mjs";
import * as scratchpadScenario from "./scratchpad.mjs";
import * as snippetsScenario from "./snippets.mjs";
import * as regexLab from "./regex-lab.mjs";
import * as sshHosts from "./ssh-hosts.mjs";
import * as stats from "./stats.mjs";
import * as streamRules from "./stream-rules.mjs";
import * as taskRunner from "./task-runner.mjs";
import * as terraform from "./terraform.mjs";
import * as testRunner from "./test-runner.mjs";
import * as todoScan from "./todo-scan.mjs";
import * as transcriptGroup from "./transcript-group.mjs";
import * as transcriptOrder from "./transcript-order.mjs";
import * as voiceScenario from "./voice.mjs";
import { failures, freeLoopbackProvider, spawnHelper, startRuntime } from "./lib.mjs";

const SCENARIOS = {
  "ast-search": { run: astSearch.astSearch, scripts: astSearch.scripts },
  checkpoints: {
    run: checkpointsScenario.checkpoints,
    scripts: checkpointsScenario.scripts,
    runtimeArgs: ["--allow-files", ".", "--allow-file-writes", "."],
  },
  "auto-format": {
    run: autoFormat.autoFormat,
    scripts: autoFormat.scripts,
    runtimeArgs: ["--allow-files", "."],
    modelEnv: { QUALIFY_SYSTEM_MARK: "Auto-format ran" },
  },
  "code-intel": { run: codeIntel.codeIntel, scripts: codeIntel.scripts },
  "cost-guard": { run: costGuardScenario.costGuard, scripts: costGuardScenario.scripts },
  containers: {
    run: containers.containers,
    scripts: containers.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  database: { run: database.database, scripts: database.scripts },
  openapi: {
    run: openapiScenario.openapi,
    scripts: openapiScenario.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "log-tail": {
    run: logTail.logTail,
    scripts: logTail.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "logs-search": {
    run: logsSearch.logsSearch,
    scripts: logsSearch.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  coverage: {
    run: coverageScenario.coverage,
    scripts: coverageScenario.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "local-models": { run: localModels.localModels, scripts: localModels.scripts },
  "dep-updates": { run: depUpdates.depUpdates, scripts: depUpdates.scripts },
  "db-migrations": { run: dbMigrations.dbMigrations, scripts: dbMigrations.scripts },
  debugger: { run: debuggerScenario.debuggerScenario, scripts: debuggerScenario.scripts },
  diagrams: {
    run: diagramsScenario.diagrams,
    scripts: diagramsScenario.scripts,
    modelEnv: { QUALIFY_SYSTEM_MARK: "diagram.render tool" },
  },
  "docs-lookup": { run: docsLookup.docsLookup, scripts: docsLookup.scripts },
  "docs-preview": { run: docsPreview.docsPreview, scripts: docsPreview.scripts },
  "port-manager": { run: portManager.portManager, scripts: portManager.scripts },
  "failure-cards": {
    run: failureCards.failureCards,
    scripts: failureCards.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "file-explorer": {
    run: fileExplorer.fileExplorer,
    scripts: fileExplorer.scripts,
    runtimeArgs: ["--allow-files", ".", "--allow-file-writes", "."],
  },
  "fixture-surfaces": { run: fixtureSurfaces.fixtureSurfaces, scripts: fixtureSurfaces.scripts },
  forgejo: { run: forgejo.forgejo, scripts: forgejo.scripts },
  github: { run: github.github, scripts: github.scripts },
  "http-client": { run: httpClient.httpClient, scripts: httpClient.scripts },
  graphql: {
    run: graphqlScenario.graphql,
    scripts: graphqlScenario.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "env-doctor": { run: envDoctor.envDoctor, scripts: envDoctor.scripts },
  "env-files": { run: envFiles.envFiles, scripts: envFiles.scripts },
  "data-explorer": { run: dataExplorer.dataExplorer, scripts: dataExplorer.scripts },
  "search-replace": { run: searchReplace.searchReplace, scripts: searchReplace.scripts },
  "secrets-scan": {
    run: secretsScan.secretsScan,
    scripts: secretsScan.scripts,
    runtimeArgs: ["--allow-files", ".", "--allow-file-writes", "."],
    modelEnv: { QUALIFY_SYSTEM_MARK: "leaked credentials" },
  },
  "error-tracker": { run: errorTracker.errorTracker, scripts: errorTracker.scripts },
  i18n: { run: i18n.i18n, scripts: i18n.scripts },
  init: { run: init.initScenario, scripts: init.scripts },
  revert: {
    run: revertScenario.revertScenario,
    scripts: revertScenario.scripts,
    runtimeArgs: ["--allow-files", ".", "--allow-file-writes", "."],
  },
  research: { run: researchScenario.research, scripts: researchScenario.scripts },
  cloud: { run: cloud.cloud, scripts: cloud.scripts },
  kubernetes: { run: kubernetes.kubernetes, scripts: kubernetes.scripts },
  "release-notes": { run: releaseNotes.releaseNotes, scripts: releaseNotes.scripts },
  "regex-lab": {
    run: regexLab.regexLab,
    scripts: regexLab.scripts,
    runtimeArgs: ["--allow-files", ".", "--allow-file-writes", "."],
  },
  review: { run: review.review, scripts: review.scripts },
  "security-scan": { run: securityScan.securityScan, scripts: securityScan.scripts },
  "shell-hooks": {
    run: shellHooks.shellHooks,
    scripts: shellHooks.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  scratchpad: { run: scratchpadScenario.scratchpad, scripts: scratchpadScenario.scripts },
  snippets: {
    run: snippetsScenario.snippets,
    scripts: snippetsScenario.scripts,
    runtimeArgs: ["--allow-files", ".", "--allow-file-writes", "."],
  },
  "ssh-hosts": { run: sshHosts.sshHosts, scripts: sshHosts.scripts },
  "edit-card": {
    run: editCard.editCard,
    scripts: editCard.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "eval-kernel": { run: evalKernel.evalKernel, scripts: evalKernel.scripts },
  "reader-formats": { run: readerFormats.readerFormats, scripts: readerFormats.scripts },
  notebook: { run: notebook.notebook, scripts: notebook.scripts },
  leftovers: { run: leftovers.leftovers, scripts: leftovers.scripts },
  licenses: { run: licenses.licenses, scripts: licenses.scripts },
  "plugin-panels": { run: pluginPanels.pluginPanels, scripts: pluginPanels.scripts },
  "output-styles": {
    run: outputStyles.outputStyles,
    scripts: outputStyles.scripts,
    modelEnv: { QUALIFY_SYSTEM_MARK: "Response style" },
  },
  plan: { run: plan.plan, scripts: plan.scripts },
  plane: { run: plane.plane, scripts: plane.scripts },
  linear: { run: linear.linear, scripts: linear.scripts },
  slack: { run: slackScenario.slack, scripts: slackScenario.scripts },
  notion: { run: notionScenario.notion, scripts: notionScenario.scripts },
  confluence: { run: confluenceScenario.confluence, scripts: confluenceScenario.scripts },
  discord: { run: discordScenario.discord, scripts: discordScenario.scripts },
  gitlab: { run: gitlabScenario.gitlab, scripts: gitlabScenario.scripts },
  bitbucket: { run: bitbucketScenario.bitbucket, scripts: bitbucketScenario.scripts },
  incidents: { run: incidentsScenario.incidents, scripts: incidentsScenario.scripts },
  asana: { run: asanaScenario.asana, scripts: asanaScenario.scripts },
  clickup: { run: clickupScenario.clickup, scripts: clickupScenario.scripts },
  todoist: { run: todoistScenario.todoist, scripts: todoistScenario.scripts },
  airtable: { run: airtableScenario.airtable, scripts: airtableScenario.scripts },
  stats: { run: stats.stats, scripts: stats.scripts },
  "stream-rules": { run: streamRules.streamRules, scripts: streamRules.scripts },
  experiments: {
    run: experiments.experiments,
    scripts: experiments.scripts,
    runtimeArgs: ["--allow-files", ".", "--allow-file-writes", "."],
    modelEnv: { QUALIFY_SYSTEM_MARK: "Experiment loop active" },
  },
  terraform: { run: terraform.terraform, scripts: terraform.scripts },
  "dep-graph": {
    run: depGraph.depGraph,
    scripts: depGraph.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "bundle-size": {
    run: bundleSize.bundleSize,
    scripts: bundleSize.scripts,
  },
  "code-metrics": {
    run: codeMetrics.codeMetrics,
    scripts: codeMetrics.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "git-graph": {
    run: gitGraph.gitGraph,
    scripts: gitGraph.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  profiler: {
    run: profilerScenario.profiler,
    scripts: profilerScenario.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  benchmarks: {
    run: benchmarksScenario.benchmarks,
    scripts: benchmarksScenario.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "api-mock": {
    run: apiMock.apiMock,
    scripts: apiMock.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "a11y-audit": {
    run: a11yAuditScenario.a11yAudit,
    scripts: a11yAuditScenario.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "web-preview": {
    run: webPreviewScenario.webPreview,
    scripts: webPreviewScenario.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "task-runner": {
    run: taskRunner.taskRunner,
    scripts: taskRunner.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "todo-scan": {
    run: todoScan.todoScan,
    scripts: todoScan.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  "test-runner": {
    run: testRunner.testRunner,
    scripts: testRunner.scripts,
    modelEnv: { QUALIFY_SYSTEM_MARK: "The user ran the project's tests" },
  },
  voice: {
    run: voiceScenario.voice,
    scripts: voiceScenario.scripts,
    runtimeArgs: ["--allow-files", "."],
  },
  screenshot: { run: screenshotScenario.screenshot, scripts: screenshotScenario.scripts },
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

// A scenario without model scripts (the fixture surfaces) needs no provider port, which stay scarce.
// Another run can take a port between the probe and the listen: probe again until the model is up.
async function startModel(scripts, modelEnv = {}) {
  for (;;) {
    const provider = await freeLoopbackProvider();
    try {
      const fake = await spawnHelper(
        "fake-model.mjs",
        {
          QUALIFY_SCRIPTS: JSON.stringify(scripts),
          QUALIFY_MODEL_PORT: String(provider.port),
          ...modelEnv,
        },
        "fake model on",
      );
      return { provider, fake };
    } catch (error) {
      if (!String(error).includes("EADDRINUSE")) throw error;
    }
  }
}
const { provider, fake } =
  Object.keys(SCENARIOS[name].scripts).length > 0
    ? await startModel(SCENARIOS[name].scripts, SCENARIOS[name].modelEnv)
    : {};
const run = await startRuntime(`${out}/run`, SCENARIOS[name].runtimeArgs);
let failed = false;
try {
  await SCENARIOS[name].run({ run, out, model: provider, log, fakeModel: fake });
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  run.stop();
  fake?.stop();
}
process.exit(failed || failures.length > 0 ? 1 : 0);
