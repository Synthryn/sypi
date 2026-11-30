import { describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { PAGE } from "./fixtures.ts";
import { createHarness, SETTINGS } from "./harness.ts";

const bad = (extra: Record<string, unknown>) => () => configuration({ ...SETTINGS, ...extra });

describe("the package settings", () => {
  it("are null until a destination exists (not connected)", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration({})).toBeNull();
    expect(configuration({ destinations: [] })).toBeNull();
  });

  it("default every choice, and the guided setup writes only the destinations", () => {
    expect(configuration({ destinations: SETTINGS.destinations })).toMatchObject({
      baseUrl: "https://api.notion.com",
      limit: 10,
      readBlocks: 150,
      readChars: 12000,
      parent: "",
      timeoutSeconds: 30,
    });
  });

  it("take each setting, a parent link reduced to its id and the base URL without a trailing slash", () => {
    expect(
      configuration({
        ...SETTINGS,
        baseUrl: "https://gateway.example.org/notion/",
        limit: 20,
        readBlocks: 500,
        readChars: 300,
        timeoutSeconds: 60,
        parent: `https://www.notion.so/Home-${PAGE.replaceAll("-", "")}?v=1`,
      }),
    ).toMatchObject({
      baseUrl: "https://gateway.example.org/notion",
      limit: 20,
      readBlocks: 500,
      readChars: 300,
      timeoutSeconds: 60,
      parent: PAGE,
    });
  });

  it("refuse what they do not understand", () => {
    expect(bad({ limit: 0 })).toThrow(/limit must be a whole number from 1 to 20/u);
    expect(bad({ readBlocks: 5 })).toThrow(/readBlocks/u);
    expect(bad({ readChars: 13000 })).toThrow(/readChars/u);
    expect(bad({ baseUrl: "ftp://x" })).toThrow(/baseUrl/u);
    expect(bad({ baseUrl: "https://u:p@x.org" })).toThrow(/credentials/u);
    expect(bad({ parent: "my notes" })).toThrow(/parent/u);
    expect(bad({ nope: 1 })).toThrow(/unknown nope/u);
    expect(() => configuration({ destinations: [{ method: "GET" }] })).toThrow(/destinationId/u);
    expect(() =>
      configuration({ destinations: [{ ...SETTINGS.destinations[0], method: "TRACE" }] }),
    ).toThrow(/method/u);
    expect(() => configuration("text")).toThrow(/expected an object/u);
  });

  it("take every key and bound the manifest declares for the settings form, with the same defaults", () => {
    const fields = manifest.settings as readonly {
      id: string;
      kind: string;
      min: number;
      max: number;
      default?: string | number;
    }[];
    const resolved = configuration({ destinations: SETTINGS.destinations }) as unknown as Record<
      string,
      unknown
    >;
    const defaulted = fields.filter((entry) => entry.default !== undefined);
    expect(defaulted.length).toBeGreaterThan(0);
    for (const field of defaulted) expect(resolved[field.id], field.id).toBe(field.default);
    const integers = fields.filter((entry) => entry.kind === "integer");
    expect(integers.length).toBeGreaterThan(0);
    for (const field of integers) {
      expect(bad({ [field.id]: field.min - 1 }), field.id).toThrow(/whole number/u);
      expect(bad({ [field.id]: field.max + 1 }), field.id).toThrow(/whole number/u);
      expect(configuration({ ...SETTINGS, [field.id]: field.max })).toMatchObject({
        [field.id]: field.max,
      });
    }
  });
});

describe("settings saved from Settings > Plugins", () => {
  it("reach the plugin on the next admitted call, without a restart", async () => {
    const h = createHarness();
    await h.invoke("notion_search", { query: "a" });
    expect(h.sent.at(-1)?.body).toMatchObject({ page_size: 10 });
    h.reconfigure({ ...SETTINGS, limit: 3 }, "c2");
    await h.invoke("notion_search", { query: "a" });
    expect(h.sent.at(-1)?.body).toMatchObject({ page_size: 3 });
  });
});
