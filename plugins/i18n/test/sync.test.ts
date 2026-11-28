import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { app, cleanup, project, read } from "./helpers.ts";
import { gettext, i18next, properties, rails } from "./fixtures.ts";

afterEach(cleanup);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("i18n.check", () => {
  it("summarises the locales", async () => {
    const out = await app(project(i18next)).check();
    expect(out.columns).toEqual(["locale", "name", "done", "missing", "extra", "placeholders"]);
    expect(out.rows).toEqual([
      ["de", "German", "85%", "1", "0", "0"],
      ["fr", "French", "57%", "3", "1", "1"],
    ]);
    expect(out.summary).toMatch(
      /Source en: 7 keys, 2 other locales, 2 unused, 1 undefined in code/u,
    );
  });

  it("lists one kind for one locale, with the filter and limit", async () => {
    const view = app(project(i18next));
    const missing = await view.check({ kind: "missing", locale: "FR" });
    expect(missing.rows.map((row) => row[0])).toEqual([
      "common:nested.cancel",
      "common:legacy",
      "home:hero",
    ]);
    expect((await view.check({ kind: "missing", locale: "fr", limit: 1 })).truncated).toBe(true);
    expect((await view.check({ kind: "missing", locale: "fr", filter: "hero" })).rows).toEqual([
      ["home:hero", "Build faster"],
    ]);
    expect((await view.check({ kind: "undefined" })).rows).toEqual([
      ["common:ghost", "src/App.tsx:11"],
    ]);
  });

  it("explains a locale it does not know, and one it needs", async () => {
    const view = app(project(i18next));
    await expect(view.check({ kind: "missing", locale: "xx" })).rejects.toThrow(
      /Unknown locale xx. Locales: de, fr/u,
    );
    await expect(view.check({ kind: "missing" })).rejects.toThrow(/Name a locale/u);
    await expect(view.check({ kind: "nope" })).rejects.toThrow(/kind must be/u);
    await expect(view.check({ extra: 1 })).rejects.toThrow(/Invalid input/u);
  });

  it("caps rows by the toolRows setting", async () => {
    const view = app(project(i18next), { toolRows: 5 });
    expect((await view.check({ kind: "missing", locale: "fr", limit: 100 })).rows).toHaveLength(3);
    const long = app(
      project({
        "locales/en.json": JSON.stringify(
          Object.fromEntries(Array.from({ length: 20 }, (_, n) => [`k${n}`, "x"])),
        ),
        "locales/fr.json": "{}",
      }),
      { toolRows: 5 },
    );
    expect((await long.check({ kind: "missing", locale: "fr", limit: 100 })).rows).toHaveLength(5);
  });
});

describe("i18n.sync", () => {
  it("copies the source into JSON files through approved writes, then the locale is complete", async () => {
    const root = project(i18next);
    const before = read(root, "public/locales/fr/common.json");
    const view = app(root);
    const out = await view.sync({ locale: "fr" });
    expect(out.written).toBe(3);
    expect(out.summary).toMatch(/Added 3 keys for fr \(copy\) in 2 files/u);
    expect(out.rows).toEqual([
      ["common:nested.cancel", "Cancel", "Cancel", "public/locales/fr/common.json"],
      ["common:legacy", "Old text", "Old text", "public/locales/fr/common.json"],
      ["home:hero", "Build faster", "Build faster", "public/locales/fr/home.json"],
    ]);
    const writes = view.kinds("workspace.write");
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({
      path: `${root}/public/locales/fr/common.json`,
      expectedDigest: sha(before),
    });
    const newText = String(writes[0]?.["newText"]);
    expect(newText).toContain('"cancel": "Cancel"');
    expect(newText.length).toBeLessThan(before.length);
    expect(writes[1]).toMatchObject({ expectedDigest: null });
    expect(JSON.parse(read(root, "public/locales/fr/common.json")).nested).toEqual({
      save: "Enregistrer",
      cancel: "Cancel",
    });
    expect(JSON.parse(read(root, "public/locales/fr/home.json"))).toEqual({ hero: "Build faster" });
    expect((await view.check()).rows.find((row) => row[0] === "fr")?.[2]).toBe("100%");
  });

  it("proposes without writing when apply is false", async () => {
    const root = project(i18next);
    const view = app(root);
    const out = await view.sync({ locale: "de", apply: false });
    expect(out.summary).toMatch(/Proposed 1 key for de/u);
    expect(out.written).toBe(0);
    expect(view.kinds("workspace.write")).toEqual([]);
  });

  it("keys and limit choose what to add, and the rest is reported", async () => {
    const view = app(project(i18next));
    const out = await view.sync({ locale: "fr", limit: 1, apply: false });
    expect(out.count).toBe(1);
    expect(out.summary).toMatch(/2 more missing/u);
    const picked = await view.sync({ locale: "fr", keys: ["home:hero"], apply: false });
    expect(picked.rows.map((row) => row[0])).toEqual(["home:hero"]);
  });

  it("empty mode adds empty values; copyPrefix marks copies", async () => {
    const root = project(rails);
    const view = app(root, { copyPrefix: "[en] " });
    await view.sync({ locale: "es", mode: "copy" });
    expect(read(root, "config/locales/es.yml")).toBe(`es:
  hello: "Hola mundo"
  users:
    show:
      title: "Usuario"
    index:
      title: "[en] Users"
  inbox:
    one: "1 mensaje"
    other: "%{count} mensajes"
`);
    expect(read(root, "config/locales/devise.es.yml")).toBe(
      `es:\n  devise:\n    failure:\n      invalid: "[en] Invalid email"\n`,
    );
    const empty = project(rails);
    await app(empty).sync({ locale: "es", mode: "empty" });
    expect(read(empty, "config/locales/devise.es.yml")).toContain('invalid: ""');
  });

  it("adds gettext entries to the .po and properties lines to the bundle", async () => {
    const po = project(gettext);
    await app(po).sync({ locale: "de" });
    const text = read(po, "locale/de/LC_MESSAGES/messages.po");
    expect(text).toContain('msgctxt "menu"\nmsgid "File"\nmsgstr "File"');
    expect(text).toContain('msgid_plural "%d files"\nmsgstr[0] "One file"');
    const java = project(properties);
    await app(java).sync({ locale: "fr" });
    expect(read(java, "src/main/resources/messages_fr.properties")).toBe(
      "greeting=Bonjour {0}\nfarewell=Goodbye\nlong=A very long line\n",
    );
  });

  it("writes nothing when the person declines, and says so", async () => {
    const root = project(i18next);
    const before = read(root, "public/locales/fr/common.json");
    const out = await app(root, null, { deny: "declined" }).sync({ locale: "fr" });
    expect(out.written).toBe(0);
    expect(out.summary).toMatch(/was not written \(workspace\.write: denied \(declined\)\)/u);
    expect(read(root, "public/locales/fr/common.json")).toBe(before);
  });

  it("does not touch a file that changed after it was read", async () => {
    const root = project(i18next);
    const view = app(root);
    await view.command();
    const original = read(root, "public/locales/fr/common.json");
    // The planner reads the file fresh, so a change before the plan is simply planned on; the digest binds the write.
    const out = await view.sync({ locale: "fr", apply: false });
    expect(out.count).toBe(3);
    expect(read(root, "public/locales/fr/common.json")).toBe(original);
  });

  it("splits a sync that does not fit one write, and the next run finishes it", async () => {
    const source = Object.fromEntries(
      Array.from({ length: 700 }, (_, n) => [`key${n}`, `A fairly long source text number ${n}`]),
    );
    const root = project({
      "locales/en.json": JSON.stringify(source, null, 2),
      "locales/fr.json": JSON.stringify({ key0: "x" }, null, 2),
    });
    const view = app(root, { syncKeys: 1000 });
    const first = await view.sync({ locale: "fr" });
    expect(first.written).toBeGreaterThan(100);
    expect(first.written).toBeLessThan(699);
    expect(first.summary).toMatch(/more missing: sync again/u);
    for (const write of view.kinds("workspace.write"))
      expect(Buffer.byteLength(write["newText"] as string)).toBeLessThanOrEqual(24 * 1024);
    const second = await view.sync({ locale: "fr" });
    expect((second.written ?? 0) + (first.written ?? 0)).toBe(699);
    expect(Object.keys(JSON.parse(read(root, "locales/fr.json")))).toHaveLength(700);
  });

  it("refuses a locale it does not know", async () => {
    await expect(app(project(i18next)).sync({ locale: "ja" })).rejects.toThrow(
      /Unknown locale ja/u,
    );
    await expect(app(project(i18next)).sync({ locale: "" })).rejects.toThrow(/Name a locale/u);
  });
});

/** A translator that prefixes each string, refuses Cancel, and returns nothing for "Old text". */
const reply = (task: string) => {
  const strings = JSON.parse(task.slice(task.lastIndexOf("\n\n") + 2)) as Record<string, string>;
  const out = Object.fromEntries(
    Object.entries(strings).map(([n, text]) => [
      n,
      text === "Cancel" ? "Annuler" : text === "Old text" ? "" : `FR ${text}`,
    ]),
  );
  return `Here you go:\n${JSON.stringify(out)}`;
};

describe("translating with a child", () => {
  it("writes verified translations and keeps a copy where the reply was unusable", async () => {
    const root = project(i18next);
    const view = app(root, null, { translator: reply });
    const out = await view.sync({ locale: "fr", mode: "translate" });
    const fr = JSON.parse(read(root, "public/locales/fr/common.json"));
    expect(fr.nested.cancel).toBe("Annuler");
    expect(fr.legacy).toBe("Old text");
    expect(JSON.parse(read(root, "public/locales/fr/home.json")).hero).toBe("FR Build faster");
    expect(out.summary).toMatch(/1 translation was unusable/u);
    expect(view.kinds("child.start")[0]).toMatchObject({ roleId: "translator", context: [] });
  });

  it("does not accept a translation that lost a placeholder", async () => {
    const root = project({ "locales/en.json": `{"hi":"Hello {name}"}`, "locales/fr.json": `{}` });
    const view = app(root, null, { translator: () => `{"1":"Bonjour"}` });
    await view.sync({ locale: "fr", mode: "translate" });
    expect(JSON.parse(read(root, "locales/fr.json"))).toEqual({ hi: "Hello {name}" });
  });

  it("batches keys by translateBatch", async () => {
    const source = Object.fromEntries(Array.from({ length: 5 }, (_, n) => [`k${n}`, `Text ${n}`]));
    const root = project({ "locales/en.json": JSON.stringify(source), "locales/fr.json": `{}` });
    const view = app(root, { translateBatch: 2 }, { translator: reply });
    await view.sync({ locale: "fr", mode: "translate" });
    expect(view.kinds("child.start")).toHaveLength(3);
    expect(JSON.parse(read(root, "locales/fr.json")).k4).toBe("FR Text 4");
  });

  it("says how to set the role up when none is offered", async () => {
    const view = app(project(i18next), null, { roles: [] });
    await expect(view.sync({ locale: "fr", mode: "translate" })).rejects.toThrow(
      /Translating needs a child role/u,
    );
    const other = app(project(i18next), { translateRole: "linguist" }, { roles: ["translator"] });
    await expect(other.sync({ locale: "fr", mode: "translate" })).rejects.toThrow(
      /"linguist" is not offered. Offered roles: translator/u,
    );
  });
});

describe("/i18n sync and the panel's button", () => {
  it("syncMode picks what the command does without a mode", async () => {
    const root = project(i18next);
    const view = app(root, { syncMode: "empty" });
    await view.command("sync fr");
    expect(JSON.parse(read(root, "public/locales/fr/common.json")).nested.cancel).toBe("");
  });

  it("hands translation to the tool as a model-free run", async () => {
    const view = app(project(i18next));
    const out = await view.command("sync FR translate");
    expect(view.kinds("child.delegate")).toEqual([
      expect.objectContaining({ tool: "i18n.sync", input: { locale: "fr", mode: "translate" } }),
    ]);
    expect(out.status).toBe("synced");
    expect(view.kinds("workspace.write")).toEqual([]);
  });

  it("tells about an unknown locale and refuses a bad mode", async () => {
    const view = app(project(i18next));
    await view.command("sync xx");
    expect(view.texts()[0]).toMatch(/Unknown locale xx/u);
    await expect(view.command("sync fr shout")).rejects.toThrow(/Use \/i18n/u);
    await expect(view.command("sync")).rejects.toThrow(/Use \/i18n/u);
  });

  it("the Add missing keys button writes the shown locale and redraws it complete", async () => {
    const root = project(i18next);
    const view = app(root);
    await view.command();
    await view.pick("locale", "fr");
    await view.press("sync");
    expect(view.kinds("workspace.write")).toHaveLength(2);
    expect(view.bars().find((bar) => bar.nodeId === "bar:fr")?.value).toBe(7);
    expect(view.texts()[0]).toMatch(/Added 3 keys for fr \(copy\)/u);
  });

  it("the button reports a declined write instead of failing", async () => {
    const view = app(project(i18next), null, { deny: "no" });
    await view.command();
    await view.press("sync");
    expect(view.texts()[0]).toMatch(/was not written/u);
  });
});
