// i18n end to end on the real runtime: /i18n draws a progress bar per locale and the missing-keys table,
// the model checks a locale with i18n.check, the panel's Add missing keys button writes French through an
// approved diff (a new namespace file included), and `/i18n sync nl translate` hands the work to
// i18n.sync as a model-free run whose translator child (bound to the profile model) answers in Dutch.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const FILES = {
  "public/locales/en/common.json": json({
    title: "Hello",
    welcome: "Welcome, {{name}}!",
    items_one: "{{count}} item",
    items_other: "{{count}} items",
    nested: { save: "Save", cancel: "Cancel" },
    legacy: "Old text",
  }),
  "public/locales/en/home.json": json({ hero: "Build faster" }),
  "public/locales/fr/common.json": json({
    title: "Bonjour",
    welcome: "Bienvenue, {{nom}} !",
    items_one: "{{count}} élément",
    items_many: "{{count}} éléments",
    items_other: "{{count}} éléments",
    nested: { save: "Enregistrer" },
    obsolete: "Vieux",
  }),
  "public/locales/nl/common.json": "{}\n",
  "src/App.tsx": `export const App = ({ t }) => [t("common:title"), t("common:welcome"), t("items"), t("nested.save"), t("common:ghost")];\n`,
};
const DUTCH = {
  1: "Hallo",
  2: "Welkom, {{name}}!",
  3: "{{count}} item",
  4: "{{count}} items",
  5: "Opslaan",
  6: "Annuleren",
  7: "Oude tekst",
  8: "Sneller bouwen",
};

export const scripts = {
  "list the missing french keys": {
    steps: [{ tool: "i18n.check", args: { kind: "missing", locale: "fr" } }],
    final: "Those French keys are missing.",
  },
  "Translate these interface strings": { steps: [{ text: JSON.stringify(DUTCH) }] },
};

/** The newest /i18n panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "i18n",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function i18n({ run, out, model, log }) {
  const workspace = run.workspace;
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    writeFileSync(join(workspace, path), text);
  }
  const read = (path) => JSON.parse(readFileSync(join(workspace, path), "utf8"));
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "i18n");
  await sleep(1500);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 60,
        cellsOnly: true,
        timeout: 20,
        ...options,
      }),
    );
  const stop = autoApprove(client);

  await pluginCommand(client, "i18n", "");
  let text = await panel(client);
  check(
    "/i18n draws a progress bar per locale with its completeness",
    text.includes('"kind":"progress"') &&
      text.includes("French (fr) · 57% · 3 missing") &&
      text.includes("Dutch (nl) · 0% · 7 missing"),
  );
  check(
    "the missing keys are a table of key and source text",
    text.includes('"kind":"table"') && text.includes("common:nested.cancel"),
  );
  shot("i18n-1-panel.png");

  await sendMessage(client, "please list the missing french keys");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "i18n.check listed the French keys from the layout's namespaces",
    tools.some(
      (entry) => /common:nested\.cancel/u.test(entry.content) && /home:hero/u.test(entry.content),
    ),
  );

  await viewAction(
    client,
    await until("the locale choice", () => findAction(client, "i18n", /^locale$/u)),
    { kind: "choice", optionId: "fr" },
  );
  await until("the French rows", async () => (await panel(client)).includes("home:hero"));
  await viewAction(
    client,
    await until("the add button", () => findAction(client, "i18n", /^sync$/u)),
    { kind: "press" },
  );
  await until("the French namespace file written", () =>
    existsSync(join(workspace, "public/locales/fr/home.json")) ? true : undefined,
  );
  check(
    "Add missing keys put the source text into the French files through approved diffs",
    read("public/locales/fr/common.json").nested.cancel === "Cancel" &&
      read("public/locales/fr/common.json").nested.save === "Enregistrer" &&
      read("public/locales/fr/home.json").hero === "Build faster",
  );
  await until("French complete", async () => (await panel(client)).includes("French (fr) · 100%"));
  shot("i18n-2-synced.png");

  await pluginCommand(client, "i18n", "sync nl translate");
  await until(
    "the Dutch namespace file written",
    () => (existsSync(join(workspace, "public/locales/nl/home.json")) ? true : undefined),
    90000,
  );
  const dutch = read("public/locales/nl/common.json");
  check(
    "/i18n sync nl translate wrote the translator child's Dutch, placeholders intact",
    dutch.nested.cancel === "Annuleren" &&
      dutch.welcome === "Welkom, {{name}}!" &&
      read("public/locales/nl/home.json").hero === "Sneller bouwen",
  );
  await pluginCommand(client, "i18n", "");
  check("the panel shows Dutch complete too", (await panel(client)).includes("Dutch (nl) · 100%"));
  shot("i18n-3-translated.png");
  stop();
}
