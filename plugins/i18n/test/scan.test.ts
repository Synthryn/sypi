import { afterEach, describe, expect, it } from "vitest";
import { describe as describeFile, normalize } from "../src/discover.ts";
import { Scanner } from "../src/scanner.ts";
import { configuration, DEFAULTS } from "../src/config.ts";
import { cleanup, project, write } from "./helpers.ts";
import { gettext, i18next, nextIntl, properties, rails, vueI18n } from "./fixtures.ts";

afterEach(cleanup);

const scan = (files: Record<string, string>, config: unknown = null) => {
  const root = project(files);
  const found = new Scanner(root).scan(configuration(config), true);
  const by = (code: string) => found.report.locales.find((item) => item.code === code);
  return { root, found, report: found.report, by };
};
const keys = (list: readonly { key: string }[]) => list.map((item) => item.key).toSorted();

describe("which files are locale files", () => {
  it.each([
    ["public/locales/fr/common.json", "fr", "common"],
    ["messages/pt_br.json", "pt-BR", undefined],
    ["config/locales/devise.es.yml", "es", undefined],
    ["src/main/resources/messages_pt_BR.properties", "pt-BR", undefined],
    ["locale/de/LC_MESSAGES/messages.po", "de", undefined],
    ["src/i18n/zh-Hans.json", "zh-Hans", undefined],
  ])("%s", (path, locale, namespace) => {
    const described = describeFile(path, DEFAULTS);
    expect(described?.locale).toBe(locale);
    expect(described?.namespace).toBe(namespace);
  });

  it.each([
    "package.json",
    "src/data/en.json",
    "locales/index.json",
    "locales/app.json",
    "config/settings.yml",
    "docs/readme.md",
  ])("%s is not one", (path) => expect(describeFile(path, DEFAULTS)).toBeUndefined());

  it("knows languages from words that look like codes", () => {
    expect(normalize("EN_us")).toBe("en-US");
    expect(["app", "api", "common", "x"].map(normalize)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("i18next layout", () => {
  const { report, by } = scan(i18next);

  it("finds the namespaced locales and measures them against the source", () => {
    expect(report.source?.code).toBe("en");
    expect(report.sourceKeys).toBe(7);
    expect(report.locales.map((item) => [item.code, item.done, item.percent])).toEqual([
      ["de", 6, 85],
      ["fr", 4, 57],
    ]);
  });

  it("reports missing keys by their namespace, and an empty translation as missing", () => {
    expect(keys(by("fr")?.missing ?? [])).toEqual([
      "common:legacy",
      "common:nested.cancel",
      "home:hero",
    ]);
    expect(keys(by("de")?.missing ?? [])).toEqual(["common:legacy"]);
  });

  it("treats plural forms as one key, so French's extra form is not an extra key", () => {
    expect(keys(by("fr")?.extra ?? [])).toEqual(["common:obsolete"]);
    expect(by("fr")?.missing.some((item) => item.key.startsWith("common:items"))).toBe(false);
  });

  it("finds a placeholder that was renamed", () => {
    expect(by("fr")?.placeholders).toEqual([
      expect.objectContaining({ key: "common:welcome", source: "{{name}}", target: "{{nom}}" }),
    ]);
    expect(by("de")?.placeholders).toEqual([]);
  });

  it("finds unused and undefined keys from the code, honouring suffix lookups and dynamic keys", () => {
    expect(keys(report.unused)).toEqual(["common:legacy", "home:hero"]);
    expect(report.undefinedKeys).toEqual([{ key: "common:ghost", path: "src/App.tsx", line: 11 }]);
  });
});

describe("other layouts", () => {
  it("next-intl: namespaces are objects; scoped t('key') resolves by suffix", () => {
    const { by, report } = scan(nextIntl);
    expect(keys(by("es")?.missing ?? [])).toEqual(["Home.cta"]);
    expect(keys(by("es")?.extra ?? [])).toEqual(["Nav.extra"]);
    expect(keys(report.unused)).toEqual(["Nav.about"]);
    expect(report.undefinedKeys).toEqual([]);
  });

  it("vue-i18n yaml: lists and block scalars count; a top-level key that is no locale stays in the key", () => {
    const { by } = scan(vueI18n);
    expect(keys(by("de")?.missing ?? [])).toEqual(["app.greeting"]);
    expect(keys(by("fr")?.missing ?? [])).toEqual(["app.greeting", "menu[0]", "menu[1]", "note"]);
  });

  it("Rails: the root key is the locale, a plural family is one key, relative keys resolve", () => {
    const { by, report } = scan(rails);
    expect(report.sourceKeys).toBe(5);
    expect(keys(by("es")?.missing ?? [])).toEqual(["devise.failure.invalid", "users.index.title"]);
    expect(by("es")?.placeholders).toEqual([
      expect.objectContaining({ key: "users.show.title", source: "%{name}", target: "" }),
    ]);
    expect(keys(report.unused)).toEqual(["devise.failure.invalid", "inbox"]);
    expect(report.undefinedKeys).toEqual([]);
  });

  it("gettext: the messages are the source when no file names the source locale", () => {
    const { by, report } = scan(gettext);
    expect(report.sourceKeys).toBe(4);
    expect(by("fr")?.percent).toBe(100);
    expect(keys(by("de")?.missing ?? [])).toEqual(["One file", "Save", "menu\u0004File"]);
    expect(by("de")?.placeholders).toEqual([
      expect.objectContaining({ key: "Hello, %s!", target: "" }),
    ]);
    expect(keys(report.unused)).toEqual(["One file", "menu\u0004File"].toSorted());
  });

  it("gettext: a fuzzy entry is missing unless fuzzyIsMissing is off", () => {
    const files = {
      ...gettext,
      "locale/fr/LC_MESSAGES/messages.po": gettext["locale/fr/LC_MESSAGES/messages.po"].replace(
        'msgid "Save"',
        '#, fuzzy\nmsgid "Save"',
      ),
    };
    expect(keys(scan(files).by("fr")?.missing ?? [])).toEqual(["Save"]);
    expect(scan(files, { fuzzyIsMissing: false }).by("fr")?.missing).toEqual([]);
  });

  it("properties: a bare bundle is the source beside its _fr sibling; gradle.properties is ignored", () => {
    const { by, report } = scan(properties);
    expect(report.source?.files.map((file) => file.path)).toEqual([
      "src/main/resources/messages.properties",
    ]);
    expect(keys(by("fr")?.missing ?? [])).toEqual(["farewell", "long"]);
    expect(report.source?.slots.get("long")?.entry.value).toBe("A very long line");
  });

  it("a locale file that cannot be read is reported, not fatal", () => {
    const { report, by } = scan({ ...nextIntl, "messages/de.json": "{ broken" });
    expect(report.problems.join()).toMatch(/messages\/de\.json.*invalid JSON/u);
    expect(by("es")).toBeDefined();
  });
});

describe("settings change what is reported", () => {
  it("sourceLocale picks the measure", () => {
    const { report } = scan(nextIntl, { sourceLocale: "es" });
    expect(report.source?.code).toBe("es");
    expect(report.locales.map((item) => item.code)).toEqual(["en"]);
    expect(keys(report.locales[0]?.missing ?? [])).toEqual(["Nav.extra"]);
  });

  it("emptyIsMissing off lets an empty translation count", () => {
    expect(scan(i18next).by("de")?.missing).toHaveLength(1);
    expect(scan(i18next, { emptyIsMissing: false }).by("de")?.missing).toEqual([]);
  });

  it("pluralSuffixes off makes every plural form its own key", () => {
    const { by, report } = scan(i18next, { pluralSuffixes: false });
    expect(report.sourceKeys).toBe(8);
    expect(keys(by("fr")?.missing ?? [])).toEqual([
      "common:legacy",
      "common:nested.cancel",
      "home:hero",
    ]);
    expect(keys(by("fr")?.extra ?? [])).toContain("common:items_many");
  });

  it("functions and patterns say which calls hold keys", () => {
    const files = { ...nextIntl, "app/page.tsx": `label("Nav.about"); custom: "Home.cta"; ` };
    expect(keys(scan(files).report.unused)).toContain("Nav.about");
    const tuned = scan(files, { functions: ["label"], patterns: ['custom: "([^"]+)"'] });
    expect(keys(tuned.report.unused)).toEqual(["Home.title"]);
  });

  it("ignoreKeys keeps run-time keys out of unused and undefined", () => {
    expect(keys(scan(i18next).report.unused)).toContain("home:hero");
    expect(keys(scan(i18next, { ignoreKeys: ["home:*", "common:ghost"] }).report.unused)).toEqual([
      "common:legacy",
    ]);
    expect(scan(i18next, { ignoreKeys: ["common:ghost"] }).report.undefinedKeys).toEqual([]);
  });

  it("checkExtra and checkPlaceholders off drop those lists", () => {
    const off = scan(i18next, { checkExtra: false, checkPlaceholders: false }).by("fr");
    expect([off?.extra, off?.placeholders]).toEqual([[], []]);
  });

  it("extraFiles reads a file outside the usual folders; localeDirs adds a folder name", () => {
    const files = { "strings/en.json": `{"a":"A","b":"B"}`, "strings/fr.json": `{"a":"A"}` };
    expect(scan(files).report.source).toBeUndefined();
    expect(keys(scan(files, { localeDirs: ["strings"] }).by("fr")?.missing ?? [])).toEqual(["b"]);
    expect(keys(scan(files, { extraFiles: ["strings/*.json"] }).by("fr")?.missing ?? [])).toEqual([
      "b",
    ]);
  });

  it("ignore keeps a folder out, and a changed file is read again", () => {
    const root = project(nextIntl);
    const scanner = new Scanner(root);
    const config = configuration(null);
    expect(scanner.scan(config, true).report.locales).toHaveLength(1);
    write(root, { "messages/es.json": `{"Home":{"title":"T","cta":"C"},"Nav":{"about":"A"}}` });
    expect(scanner.scan(config, true).report.locales[0]?.percent).toBe(100);
    expect(
      new Scanner(root).scan(configuration({ ignore: ["messages"] }), true).report.locales,
    ).toEqual([]);
  });
});
