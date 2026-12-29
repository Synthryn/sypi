import { describe, expect, it, vi } from "vitest";
import {
  createToastHub,
  gateToasts,
  type ToastRequest,
} from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { account, entry, mountModels, provider } from "./harness.tsx";

const LISTED = [
  entry("groq", "Groq", "Groq Old", { releaseDate: "2024-01-01" }),
  entry("groq", "Groq", "Groq Undated"),
  entry("groq", "Groq", "Groq New", { releaseDate: "2025-06-01" }),
  entry("groq", "Groq", "Groq Retired", { releaseDate: "2023-01-01", deprecated: true }),
];
const ONLY_DEFAULT = entry("solo", "Solo", "Solo Default", { unlisted: true });

const source = (models = LISTED) =>
  inMemoryModels({
    models,
    providers: [
      provider("groq", "Groq", "api-key", [account("groq", "groq-new")]),
      provider("solo", "Solo", "api-key", [account("solo", "solo-default")]),
    ],
    ...(models[0] === undefined ? {} : { current: models[0].key }),
  });

const open = async (settings: { models?: object } = {}, models = LISTED) => {
  const src = source(models);
  const m = await mountModels(
    src,
    { models: { catalogHintDismissed: false, ...settings.models } },
    { columns: 100, rows: 40 },
  );
  await m.actions.run("model.pick");
  await m.settle();
  return { m, src };
};

describe("catalog hint in the model picker", () => {
  it("shows by default, says what is fetched and from where, and fits a phone", async () => {
    const { m } = await open();
    const flat = m.frame().replace(/[▐▌│]/gu, " ").replace(/\s+/gu, " ");
    expect(flat).toContain("(models.dev, pi.dev, OpenRouter)");
    expect(flat).toContain("no keys or chat content are sent");
    const phone = await mountModels(
      source(),
      { models: { catalogHintDismissed: false } },
      { columns: 40, rows: 40 },
    );
    await phone.actions.run("model.pick");
    await phone.settle();
    expect(phone.frame()).toContain("Turn on catalogs");
    const lines = phone.frame().split("\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(40);
  });

  it("keeps the footer rules inside the side borders of the sheet", async () => {
    const { m } = await open();
    // Every straight rule inside the card; its own top and bottom edges have corners.
    const rules = m
      .frame()
      .split("\n")
      .filter((line) => line.includes("──────────") && !/[╭╮╰╯]/u.test(line));
    expect(rules.length).toBeGreaterThan(1);
    for (const line of rules) expect(line.trim()).toMatch(/^│.*│$/u);
  });

  it("is absent once a catalog is on", async () => {
    const { m } = await open({ models: { sources: "provider,models.dev" } });
    expect(m.frame()).not.toContain("Turn on catalogs");
  });

  it("stays gone after the dismiss key, including after reopening", async () => {
    const { m } = await open();
    await m.keys("{Alt>}q{/Alt}");
    expect(m.frame()).not.toContain("Turn on catalogs");
    expect(m.frame()).toContain("Groq New");
    await m.keys("{Escape}");
    await m.actions.run("model.pick");
    await m.settle();
    expect(m.frame()).not.toContain("Turn on catalogs");
  });

  it("turns the catalogs on with the recommended sources and lists again", async () => {
    const { m, src } = await open();
    const listed = vi.spyOn(src, "models");
    const hub = createToastHub(m.app, () => m.config.get().toasts);
    const said: ToastRequest[] = [];
    gateToasts(m.app, (request) => (said.push(request), "show"));
    await m.keys("{Alt>}l{/Alt}");
    hub.dispose();
    expect(m.sourceWrites).toEqual([["provider", "models.dev", "pi.dev", "openrouter"]]);
    expect(listed).toHaveBeenCalled();
    expect(said.map((request) => request.text)).toEqual(["Public model catalogs are on."]);
    expect(m.frame()).not.toContain("Turn on catalogs");
  });

  it("explains a default-only provider even after dismissal", async () => {
    const { m } = await open({ models: { catalogHintDismissed: true } }, [ONLY_DEFAULT]);
    expect(m.frame()).not.toContain("Turn on catalogs");
    expect(m.frame().replace(/[▐▌]/gu, " ").replace(/\s+/gu, " ")).toContain(
      "Solo does not list its models, so only its default is shown.",
    );
  });

  it("does not claim a provider with several listed models is default-only", async () => {
    const { m } = await open({ models: { catalogHintDismissed: true } });
    expect(m.frame()).not.toContain("does not list its models");
    expect(m.frame()).not.toContain("Turn on catalogs");
  });
});

const rows = (frame: string, names: string[]): string[] =>
  names.toSorted((a, b) => frame.lastIndexOf(a) - frame.lastIndexOf(b));

describe("model order and tags", () => {
  it("lists newest first within a provider, undated last, and tags deprecated models", async () => {
    const { m } = await open({ models: { recentCount: 0 } });
    const names = ["Groq New", "Groq Old", "Groq Retired", "Groq Undated"];
    expect(rows(m.frame(), names)).toEqual(names);
    expect(m.frame()).toMatch(/Groq Retired[^\n]*deprecated/u);
    expect(m.frame()).not.toMatch(/Groq New[^\n]*deprecated/u);
  });

  it("puts a recent model above newer ones", async () => {
    const old = LISTED[0];
    const { m } = await open({ models: { recent: old?.key } });
    const frame = m.frame();
    expect(frame.indexOf("Groq Old")).toBeLessThan(frame.indexOf("Groq New"));
    expect(frame.lastIndexOf("Groq Old")).toBeGreaterThan(frame.lastIndexOf("Groq New"));
  });
});
