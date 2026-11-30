// In-process measurements on the built client (no PTY): palette filtering and config hot reload.
// Prints one JSON object. Run as a child of run.mjs so each repeat starts a cold process.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { percentile, scratch, sleep } from "./lib.mjs";

// tsc's per-module output of the client, kept by the build next to the bundle (scripts/build.mjs).
const dist = join(import.meta.dirname, "..", "..", ".cache", "perf-modules", "apps", "sypi", "src");
const load = (path) => import(pathToFileURL(join(dist, path)).href);
const [{ rank }, { Settings }, { SETTINGS }, { bindSettings }, { configFrom }] = await Promise.all([
  load("features/palette/scopes.js"),
  load("config/settings.js"),
  load("config/definitions.js"),
  load("config/bind.js"),
  load("config/schema.js"),
]);
const { paletteSources } = await load("features/palette/index.js");
const { testConfig } = await load("testing/settings.js");
const { createClientStore } = await load("state/client-store.js");
const { createStore } = await load("state/create-store.js");
const { createAppStore } = await load("state/app-state.js");

const words = "the quick agent reads a file then plans an edit while the terminal stays calm".split(
  " ",
);
const text = (i, n) =>
  Array.from({ length: n }, (_, k) => words[(i + k * 7) % words.length]).join(" ");
const timed = (fn) => {
  const started = performance.now();
  fn();
  return performance.now() - started;
};

// Palette: every entry ranked for a query (commands, sessions, settings share this), and the
// message scope over a 10,000-message session.
const items = Array.from({ length: 10_000 }, (_, i) => ({
  id: `i${i}`,
  label: `Entry ${i} ${text(i, 4)}`,
  keywords: text(i, 3),
}));
const queries = [
  "e",
  "en",
  "ent",
  "entr",
  "the",
  "quick",
  "agent r",
  "cal",
  "xyz",
  "plans",
  "edit w",
  "terminal",
  "a",
  "file",
  "stays",
  "reads",
  "calm",
  "then",
  "ent 9",
  "zz",
];
const rankTimes = queries.map((query) => timed(() => rank(items, query)));

const client = createClientStore({ schedule: () => () => undefined });
client.switchSession("s1");
let seq = 0;
for (let i = 0; i < 10_000; i++) {
  client.push(
    { sessionId: "s1", seq: ++seq, type: "message.started", messageId: `m${i}`, role: "assistant" },
    {
      sessionId: "s1",
      seq: ++seq,
      type: "block.delta",
      messageId: `m${i}`,
      blockId: `m${i}-b`,
      text: text(i, 24),
    },
  );
}
client.flush();
const messages = paletteSources(testConfig(), { list: () => [] }, client).find(
  (source) => source.id === "messages",
);
const messageTimes = queries.map((query) => timed(() => messages.items(`@messages ${query}`)));

// Hot reload: file written -> watcher detects it (settings observe) -> the live config store holds it.
const dirs = scratch("inproc");
const settings = new Settings({ registry: SETTINGS, home: dirs.home, workspace: dirs.workspace });
const config = createStore(configFrom(settings, dirs.home));
const app = createAppStore({
  themeId: "synthryn-dark",
  runtime: { profile: "p", workspace: dirs.workspace },
});
const detectMs = [];
const applyMs = [];
let writtenAt = 0;
let detectedAt = 0;
settings.observe((changes) => {
  if (changes.changed.length > 0) detectedAt = performance.now();
});
bindSettings(settings, dirs.home, { config, app });
const applied = { at: 0 };
config.subscribe(() => {
  applied.at = performance.now();
});
settings.start();
for (let i = 0; i < 6; i++) {
  detectedAt = applied.at = 0;
  writtenAt = performance.now();
  writeFileSync(
    join(dirs.home, "config", "settings.toml"),
    `[onboarding]\ndone = true\n[labels]\ncomposerPlaceholder = "Prompt ${i}"\n`,
  );
  for (let waited = 0; applied.at === 0 && waited < 3000; waited += 5) await sleep(5);
  if (applied.at === 0) throw new Error("the changed setting never reached the config store");
  if (i === 0) continue; // the first change warms the watcher
  detectMs.push(detectedAt - writtenAt);
  applyMs.push(applied.at - detectedAt);
}
settings.close();
dirs.remove();
console.log(
  JSON.stringify({
    paletteRank10kMs: percentile(rankTimes, 95),
    paletteMessages10kMs: percentile(messageTimes, 95),
    hotReloadDetectMs: percentile(detectMs, 50),
    hotReloadApplyMs: percentile(applyMs, 95),
  }),
);
process.exit(0);
