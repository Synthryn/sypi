import { afterEach, describe, expect, it } from "vitest";
import { cleanup, app, project, write } from "./helpers.ts";
import { i18next, nextIntl } from "./fixtures.ts";

afterEach(cleanup);

const many = (count: number) => {
  const source = Object.fromEntries(
    Array.from({ length: count }, (_, n) => [`k${String(n).padStart(2, "0")}`, `Text ${n}`]),
  );
  return {
    "locales/en.json": JSON.stringify(source),
    "locales/fr.json": JSON.stringify({ k00: "Texte" }),
  };
};

describe("the panel", () => {
  it("draws a bar per locale with its completeness, and the missing keys of the first one", async () => {
    const view = app(project(i18next));
    await view.command();
    expect(view.bars().map((bar) => [bar.nodeId, bar.value, bar.max, bar.label])).toEqual([
      ["bar:de", 6, 7, "German (de) · 85% · 1 missing"],
      ["bar:fr", 4, 7, "French (fr) · 57% · 3 missing"],
    ]);
    expect(view.table()?.columns.map((column) => column.label)).toEqual(["Key", "Source text"]);
    expect(view.table()?.rows).toEqual([["common:legacy", "Old text"]]);
  });

  it("switches locale and list from its choices, and narrows by the filter", async () => {
    const view = app(project(i18next));
    await view.command();
    await view.pick("locale", "fr");
    expect(view.table()?.rows.map((row) => row[0])).toEqual([
      "common:nested.cancel",
      "common:legacy",
      "home:hero",
    ]);
    await view.type("cancel");
    expect(view.table()?.rows).toEqual([["common:nested.cancel", "Cancel"]]);
    await view.type("");
    await view.pick("view", "placeholders");
    expect(view.table()?.columns.map((column) => column.label)).toEqual([
      "Key",
      "Source has",
      "Translation has",
    ]);
    expect(view.table()?.rows).toEqual([["common:welcome", "{{name}}", "{{nom}}"]]);
    await view.pick("view", "extra");
    expect(view.table()?.rows).toEqual([["common:obsolete", "Vieux"]]);
    await view.pick("view", "unused");
    expect(view.table()?.rows.map((row) => row[0])).toEqual(["common:legacy", "home:hero"]);
    await view.pick("view", "undefined");
    expect(view.table()?.rows).toEqual([["common:ghost", "src/App.tsx:11"]]);
  });

  it("pages a long list with Next and Previous", async () => {
    const view = app(project(many(10)), { rowsShown: 4 });
    await view.command();
    expect(view.table()?.rows.map((row) => row[0])).toEqual(["k01", "k02", "k03", "k04"]);
    expect(view.texts().some((text) => /9 missing, showing 1-4/u.test(text))).toBe(true);
    await view.press("next");
    await view.press("next");
    expect(view.table()?.rows.map((row) => row[0])).toEqual(["k09"]);
    expect(view.buttons().some((button) => button.nodeId === "next")).toBe(false);
    await view.press("prev");
    expect(view.table()?.rows.map((row) => row[0])).toEqual(["k05", "k06", "k07", "k08"]);
  });

  it("takes its labels, sizes and visible lists from settings", async () => {
    const root = project(i18next);
    const view = app(root, {
      barLabel: "{code}: {done}/{total}",
      keyWidth: 15,
      rowsShown: 3,
      syncLabel: "Fill in",
      rescanLabel: "Again",
      checkUndefined: false,
    });
    await view.command();
    expect(view.bars().map((bar) => bar.label)).toEqual(["de: 6/7", "fr: 4/7"]);
    await view.pick("locale", "fr");
    expect(view.table()?.rows[0]?.[0]).toBe("common:nested.…");
    expect(view.buttons().map((button) => button.label)).toContain("Fill in (3) · fr");
    expect(view.buttons().map((button) => button.label)).toContain("Again");
    const choice = view.panel().find((node) => node.kind === "choice" && node.nodeId === "view");
    expect(choice?.kind === "choice" && choice.options.map((option) => option.id)).toEqual([
      "missing",
      "extra",
      "placeholders",
      "unused",
    ]);
    view.nextConfig({ localesShown: 3, barLabel: "{name}" });
    await view.press("refresh");
    expect(view.bars().map((bar) => bar.label)).toEqual(["German", "French"]);
  });

  it("offers a prepared translate command and the files to open", async () => {
    const view = app(project(i18next));
    await view.command();
    await view.pick("locale", "fr");
    const ids = view.buttons().map((button) => button.nodeId);
    expect(ids).toContain("client:insert:/i18n sync fr translate");
    expect(ids).toContain("open:public/locales/fr/common.json");
    await view.press("open:public/locales/fr/common.json");
    expect(view.kinds("workspace.open")).toEqual([
      expect.objectContaining({ path: "public/locales/fr/common.json" }),
    ]);
    await view.press("open:../../etc/passwd");
    expect(view.kinds("workspace.open")).toHaveLength(1);
    expect(view.texts()[0]).toMatch(/moved/u);
  });

  it("says what to do when there is nothing to compare", async () => {
    const none = app(project({ "a.txt": "x" }));
    await none.command();
    expect(none.texts()[0]).toMatch(/No locale files found/u);
    const alone = app(project({ "messages/en.json": `{"a":"b"}` }));
    await alone.command();
    expect(alone.texts()[0]).toMatch(/Only the source locale en has files/u);
  });

  it("is off when the setting says so", async () => {
    const view = app(project(i18next), { enabled: false });
    await expect(view.command()).rejects.toThrow(/turned off/u);
    await view.press("refresh");
    expect(view.texts()[0]).toMatch(/turned off/u);
  });
});

const segment = (view: ReturnType<typeof app>) => {
  const node = view.status();
  return node?.kind === "badges"
    ? node.items[0]
    : node?.kind === "text"
      ? { label: node.text, tone: "neutral" }
      : undefined;
};

describe("the status segment", () => {
  it("shows the worst locale's completeness, toned by thresholds", async () => {
    const view = app(project(i18next));
    await view.command();
    expect(segment(view)).toEqual({ label: "i18n 57%", tone: "warning" });
    view.nextConfig({ statusDangerBelow: 60, statusLabel: "tr" });
    await view.press("refresh");
    expect(segment(view)).toEqual({ label: "tr 57%", tone: "danger" });
  });

  it("can count missing keys, or hide", async () => {
    const view = app(project(i18next), { status: "missing" });
    await view.command();
    expect(segment(view)?.label).toBe("i18n 4 missing");
    view.nextConfig({ status: "off" });
    await view.press("refresh");
    expect(segment(view)).toEqual({ label: "", tone: "neutral" });
  });

  it("catches up when a run ends, and redraws an open panel", async () => {
    const root = project(nextIntl);
    const view = app(root);
    await view.command();
    expect(view.bars().map((bar) => bar.value)).toEqual([2]);
    write(root, { "messages/es.json": `{"Home":{"title":"T","cta":"C"},"Nav":{"about":"A"}}` });
    await view.settled();
    expect(view.bars().map((bar) => bar.value)).toEqual([3]);
    expect(segment(view)).toEqual({ label: "i18n 100%", tone: "success" });
  });
});
