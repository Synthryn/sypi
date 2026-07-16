import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { createHarness } from "../../test/harness.ts";
import extension, {
  applyRouting,
  FilterableList,
  loadRouting,
  migrateLegacyState,
  openrouterModels,
  parseProviders,
  resetRoutingCache,
  routingPath,
  setRoute,
} from "./index.ts";

let home = "";

beforeEach(() => {
  // Every test gets an isolated temp PI dir (never the real ~/.pi).
  home = mkdtempSync(join(tmpdir(), "jardopi-openrouter-"));
  process.env["PI_CODING_AGENT_DIR"] = home;
  resetRoutingCache();
});

describe("applyRouting (payload injection)", () => {
  it("injects provider.only for a pinned model", () => {
    const out = applyRouting(
      { model: "deepseek/v3", messages: [] },
      { "deepseek/v3": "deepinfra" },
    );
    expect(out).toEqual({
      model: "deepseek/v3",
      messages: [],
      provider: { only: ["deepinfra"], allow_fallbacks: false },
    });
  });

  it("only affects the pinned model, leaving others untouched", () => {
    const routing = { "deepseek/v4": "deepseek" };
    // deepseek/v4 is pinned...
    expect(applyRouting({ model: "deepseek/v4" }, routing)).toMatchObject({
      provider: { only: ["deepseek"] },
    });
    // ...deepseek/v3 is not — identity return (no injection).
    const v3 = { model: "deepseek/v3" };
    expect(applyRouting(v3, routing)).toBe(v3);
  });

  it("never touches a non-OpenRouter payload (anthropic model id unpinned)", () => {
    const anthropic = { model: "claude-opus-4-8", messages: [] };
    expect(applyRouting(anthropic, { "deepseek/v3": "deepinfra" })).toBe(anthropic);
  });

  it("is a pure identity for junk payloads and empty routing", () => {
    const obj = { model: "deepseek/v3" };
    expect(applyRouting(obj, {})).toBe(obj);
    expect(applyRouting({ noModel: 1 }, { "deepseek/v3": "x" })).toEqual({ noModel: 1 });
    expect(applyRouting(null, { a: "b" })).toBeNull();
    expect(applyRouting("nope", { a: "b" })).toBe("nope");
  });

  it("does not mutate the input payload", () => {
    const input = { model: "deepseek/v3" };
    applyRouting(input, { "deepseek/v3": "deepinfra" });
    expect(input).toEqual({ model: "deepseek/v3" });
  });
});

describe("routing store", () => {
  it("round-trips pins through disk and clears on a blank slug", () => {
    setRoute("deepseek/v3", "deepinfra");
    setRoute("deepseek/v4", "deepseek");
    resetRoutingCache();
    expect(loadRouting()).toEqual({ "deepseek/v3": "deepinfra", "deepseek/v4": "deepseek" });

    setRoute("deepseek/v3", undefined);
    resetRoutingCache();
    expect(loadRouting()).toEqual({ "deepseek/v4": "deepseek" });
    expect(JSON.parse(readFileSync(routingPath(), "utf8"))).toEqual({
      routing: { "deepseek/v4": "deepseek" },
    });
  });

  it("returns {} when the file is missing or malformed", () => {
    expect(loadRouting()).toEqual({});
  });
});

describe("state scope + migration (T-149)", () => {
  it("keeps routing state under the jardopi/ scope (not loose in ~/.pi/agent)", () => {
    expect(routingPath()).toBe(join(home, "jardopi", "openrouter", "routing.json"));
  });

  it("migrates a pre-scope routing file into the jardopi/ scope on load", () => {
    // A pre-T-149 install wrote directly under ~/.pi/agent/.
    const legacy = join(home, "openrouter.json");
    writeFileSync(legacy, `${JSON.stringify({ routing: { "deepseek/v3": "deepinfra" } })}\n`);

    migrateLegacyState();
    resetRoutingCache();

    expect(loadRouting()).toEqual({ "deepseek/v3": "deepinfra" });
    expect(existsSync(routingPath())).toBe(true);
    expect(existsSync(legacy)).toBe(false); // removed after a successful move
  });

  it("never overwrites existing scoped state during migration", () => {
    setRoute("deepseek/v4", "deepseek"); // scoped file already present
    const legacy = join(home, "openrouter.json");
    writeFileSync(legacy, `${JSON.stringify({ routing: { "deepseek/v3": "deepinfra" } })}\n`);

    migrateLegacyState();
    resetRoutingCache();

    // The scoped file wins; the legacy file is left untouched.
    expect(loadRouting()).toEqual({ "deepseek/v4": "deepseek" });
    expect(existsSync(legacy)).toBe(true);
  });

  it("is a no-op when there is nothing to migrate", () => {
    expect(() => migrateLegacyState()).not.toThrow();
    expect(loadRouting()).toEqual({});
  });
});

describe("parseProviders", () => {
  it("extracts sorted unique slugs, falling back to name", () => {
    const json = {
      data: [
        { slug: "together", name: "Together" },
        { name: "DeepInfra" },
        { slug: "together", name: "dup" },
        { nope: true },
      ],
    };
    expect(parseProviders(json)).toEqual(["DeepInfra", "together"]);
  });

  it("returns [] for junk shapes", () => {
    expect(parseProviders(null)).toEqual([]);
    expect(parseProviders({ data: "no" })).toEqual([]);
    expect(parseProviders({})).toEqual([]);
  });
});

describe("openrouterModels", () => {
  it("keeps only OpenRouter models", () => {
    const registry = {
      getAvailable: () => [
        { id: "deepseek/v3", provider: "openrouter" },
        { id: "claude-opus", provider: "anthropic" },
        { id: "meta/llama", provider: "openrouter" },
      ],
    };
    expect(openrouterModels(registry)).toEqual(["deepseek/v3", "meta/llama"]);
  });
});

describe("extension wiring", () => {
  it("before_provider_request injects only when a pin matches", async () => {
    const h = createHarness();
    await h.load(extension);
    setRoute("deepseek/v3", "deepinfra");

    const [pinned] = await h.emit("before_provider_request", {
      type: "before_provider_request",
      payload: { model: "deepseek/v3", messages: [] },
    });
    expect(pinned).toMatchObject({ provider: { only: ["deepinfra"], allow_fallbacks: false } });

    // A different (unpinned) model → handler returns undefined (payload kept as-is).
    const [unpinned] = await h.emit("before_provider_request", {
      type: "before_provider_request",
      payload: { model: "claude-opus-4-8" },
    });
    expect(unpinned).toBeUndefined();
  });

  it("is a no-op with no pins configured", async () => {
    const h = createHarness();
    await h.load(extension);
    const [result] = await h.emit("before_provider_request", {
      type: "before_provider_request",
      payload: { model: "deepseek/v3" },
    });
    expect(result).toBeUndefined();
  });

  it("/provider fast-path sets and clears a pin", async () => {
    const h = createHarness();
    await h.load(extension);

    await h.runCommand("provider", "deepseek/v3 deepinfra");
    resetRoutingCache();
    expect(loadRouting()).toEqual({ "deepseek/v3": "deepinfra" });
    expect(h.notifications.at(-1)?.message).toContain("deepseek/v3 → deepinfra");

    await h.runCommand("provider", "deepseek/v3");
    resetRoutingCache();
    expect(loadRouting()).toEqual({});
    expect(h.notifications.at(-1)?.message).toContain("(auto)");
  });
});

describe("FilterableList type-to-filter (T-175)", () => {
  // Identity theme: assert on the raw filtered/rendered text, colors aside.
  const listTheme: SelectListTheme = {
    selectedPrefix: (t) => t,
    selectedText: (t) => t,
    description: (t) => t,
    scrollInfo: (t) => t,
    noMatch: (t) => t,
  };
  const items: SelectItem[] = [
    { value: "deepinfra", label: "deepinfra" },
    { value: "deepseek", label: "deepseek" },
    { value: "together", label: "together" },
  ];

  function make(): { list: SelectList; filter: FilterableList; renders: () => number } {
    let renderCount = 0;
    const list = new SelectList(
      items.map((item) => ({ ...item })),
      12,
      listTheme,
      {},
    );
    const filter = new FilterableList(
      list,
      () => {
        renderCount += 1;
      },
      (text) => text,
    );
    return { list, filter, renders: () => renderCount };
  }

  it("narrows the list as printable keys are typed and shows a dim filter line", () => {
    const { list, filter, renders } = make();
    filter.handleInput("t");
    expect(filter.getFilter()).toBe("t");
    expect(list.getSelectedItem()?.value).toBe("together"); // only "together" survives
    expect(filter.render(80).some((line) => line.includes("filter: t"))).toBe(true);
    expect(renders()).toBe(1); // each keystroke repaints
  });

  it("prefix-matches the item value case-insensitively", () => {
    const { list, filter } = make();
    filter.handleInput("D");
    filter.handleInput("E");
    filter.handleInput("E");
    expect(filter.getFilter()).toBe("DEE");
    expect(list.getSelectedItem()?.value).toBe("deepinfra"); // first of the deep* matches
  });

  it("shows the SelectList no-match state (and no crash) when nothing matches", () => {
    const { list, filter } = make();
    filter.handleInput("z");
    expect(list.getSelectedItem()).toBeNull();
    expect(filter.render(80).some((line) => line.includes("No matching"))).toBe(true);
  });

  it("backspace trims the filter one char at a time, restoring the list when empty", () => {
    const { list, filter } = make();
    filter.handleInput("t");
    filter.handleInput("o");
    expect(filter.getFilter()).toBe("to");
    filter.handleInput("\x7f"); // backspace
    expect(filter.getFilter()).toBe("t");
    expect(list.getSelectedItem()?.value).toBe("together");
    filter.handleInput("\x7f"); // backspace to empty
    expect(filter.getFilter()).toBe("");
    expect(filter.render(80).some((line) => line.includes("filter:"))).toBe(false); // no line when empty
  });

  it("Esc clears a non-empty filter first, then closes on the next Esc", () => {
    const { list, filter } = make();
    let cancelled = false;
    list.onCancel = (): void => {
      cancelled = true;
    };
    filter.handleInput("t");
    filter.handleInput("\x1b"); // esc → clears the filter, does NOT close
    expect(filter.getFilter()).toBe("");
    expect(cancelled).toBe(false);
    expect(list.getSelectedItem()?.value).toBe("deepinfra"); // full list restored
    filter.handleInput("\x1b"); // esc again (empty filter) → close
    expect(cancelled).toBe(true);
  });

  it("passes Enter through to the wrapped list, selecting the filtered item", () => {
    const { list, filter } = make();
    let chosen: string | undefined;
    list.onSelect = (item): void => {
      chosen = item.value;
    };
    filter.handleInput("t"); // narrow to "together"
    filter.handleInput("\r"); // enter → fall through to the list
    expect(chosen).toBe("together");
  });
});
