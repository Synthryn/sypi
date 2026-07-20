import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import {
  profilePath,
  readProfile,
  resetExtConfigWarnings,
  resetProfileWatch,
} from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import extension, {
  applyRouting,
  FilterableList,
  loadPins,
  loadRoutingFromFile,
  migrateLegacyState,
  migratePinsToProfile,
  openrouterModels,
  parseProviders,
  routingPath,
  saveRoutingFile,
  setPin,
} from "./index.ts";

let home = "";

beforeEach(() => {
  // Every test gets an isolated temp PI dir (never the real ~/.pi).
  home = mkdtempSync(join(tmpdir(), "jardopi-openrouter-"));
  process.env["PI_CODING_AGENT_DIR"] = home;
  resetExtConfigWarnings();
  resetProfileWatch();
});

/** Write a profile fixture (the active "personal" profile) with an arbitrary body. */
function writeProfileFile(name: string, body: Record<string, unknown>): void {
  writeFileSync(profilePath(name), `${JSON.stringify({ name, ...body }, null, 2)}\n`);
}

/** Read `openrouter.pins` off a profile without leaning on the (undeclared) core type. */
function pinsOf(profile: unknown): Record<string, string> | undefined {
  if (typeof profile !== "object" || profile === null) return undefined;
  const block = (profile as { openrouter?: unknown }).openrouter;
  if (typeof block !== "object" || block === null) return undefined;
  const pins = (block as { pins?: unknown }).pins;
  return typeof pins === "object" && pins !== null ? (pins as Record<string, string>) : undefined;
}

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

describe("pins store (profile-first, T-273)", () => {
  it("honors pins set in the active profile's openrouter block", () => {
    writeProfileFile("personal", { openrouter: { pins: { "deepseek/v3": "deepinfra" } } });
    expect(loadPins(home)).toEqual({ "deepseek/v3": "deepinfra" });
  });

  it("setPin writes the profile block, preserving other profile settings", () => {
    writeProfileFile("personal", {
      model: "anthropic/claude",
      openrouter: { pins: { "a/b": "x" } },
    });
    setPin(home, "deepseek/v3", "deepinfra");
    const profile = readProfile("personal");
    expect(pinsOf(profile)).toEqual({ "a/b": "x", "deepseek/v3": "deepinfra" });
    expect(profile?.model).toBe("anthropic/claude"); // sibling setting untouched
  });

  it("a present-but-empty profile block wins over a stale side file (no resurrection)", () => {
    writeProfileFile("personal", { openrouter: { pins: { "deepseek/v3": "deepinfra" } } });
    saveRoutingFile({ "old/model": "stale" }); // an inert leftover side file
    setPin(home, "deepseek/v3", undefined); // clear the last pin
    expect(loadPins(home)).toEqual({}); // empty block is authoritative; file NOT read
    expect(pinsOf(readProfile("personal"))).toEqual({}); // pins key present, empty
  });

  it("warns once and falls back to no pins on a malformed pins value", () => {
    writeProfileFile("personal", { openrouter: { pins: "not-an-object" } });
    const warned: string[] = [];
    const warn = (message: string): void => {
      warned.push(message);
    };
    expect(loadPins(home, warn)).toEqual({});
    expect(loadPins(home, warn)).toEqual({}); // still the default on a second read
    expect(warned).toHaveLength(1); // one notice per session
    expect(warned[0]).toContain("openrouter.pins");
  });

  it("falls back to the side file when there is no clean profile", () => {
    // no profile file exists → file mode for both read and write
    setPin(home, "deepseek/v3", "deepinfra");
    expect(loadRoutingFromFile()).toEqual({ "deepseek/v3": "deepinfra" });
    expect(loadPins(home)).toEqual({ "deepseek/v3": "deepinfra" });
    setPin(home, "deepseek/v3", undefined);
    expect(loadPins(home)).toEqual({});
  });
});

describe("side-file → profile migration (T-273)", () => {
  it("folds a side file into a clean profile's openrouter.pins on load", () => {
    writeProfileFile("personal", { model: "anthropic/x" }); // clean, no openrouter block yet
    saveRoutingFile({ "deepseek/v3": "deepinfra" });

    migratePinsToProfile(home);

    expect(pinsOf(readProfile("personal"))).toEqual({ "deepseek/v3": "deepinfra" });
    expect(loadPins(home)).toEqual({ "deepseek/v3": "deepinfra" });
    expect(existsSync(routingPath())).toBe(true); // file kept as an inert backup, not deleted
  });

  it("never overwrites a profile that already owns a pins block", () => {
    writeProfileFile("personal", { openrouter: { pins: { "a/b": "keep" } } });
    saveRoutingFile({ "deepseek/v3": "deepinfra" });

    migratePinsToProfile(home);

    expect(pinsOf(readProfile("personal"))).toEqual({ "a/b": "keep" });
  });

  it("keeps the side file as the fallback when there is no clean profile", () => {
    // no profile file → migration is a no-op, the file stays the source
    saveRoutingFile({ "deepseek/v3": "deepinfra" });

    migratePinsToProfile(home);

    expect(readProfile("personal")).toBeUndefined();
    expect(loadPins(home)).toEqual({ "deepseek/v3": "deepinfra" });
  });

  it("is a no-op when the side file holds no pins", () => {
    writeProfileFile("personal", {});
    expect(() => migratePinsToProfile(home)).not.toThrow();
    expect(pinsOf(readProfile("personal"))).toBeUndefined(); // no openrouter block written
  });
});

describe("secret handling", () => {
  it("never surfaces an api key placed in the profile — only pins are read", () => {
    // A secret must NEVER be read from the profile; the config reader only knows `pins`.
    writeProfileFile("personal", {
      openrouter: { pins: { "deepseek/v3": "deepinfra" }, apiKey: "sk-should-be-ignored" },
    });
    const cfg = loadPins(home);
    expect(cfg).toEqual({ "deepseek/v3": "deepinfra" });
    expect(JSON.stringify(cfg)).not.toContain("sk-should-be-ignored");
  });
});

describe("legacy state scope + migration (T-149)", () => {
  it("keeps routing state under the jardopi/ scope (not loose in ~/.pi/agent)", () => {
    expect(routingPath()).toBe(join(home, "jardopi", "openrouter", "routing.json"));
  });

  it("migrates a pre-scope routing file into the jardopi/ scope on load", () => {
    // A pre-T-149 install wrote directly under ~/.pi/agent/.
    const legacy = join(home, "openrouter.json");
    writeFileSync(legacy, `${JSON.stringify({ routing: { "deepseek/v3": "deepinfra" } })}\n`);

    migrateLegacyState();

    expect(loadRoutingFromFile()).toEqual({ "deepseek/v3": "deepinfra" });
    expect(existsSync(routingPath())).toBe(true);
    expect(existsSync(legacy)).toBe(false); // removed after a successful move
  });

  it("never overwrites existing scoped state during migration", () => {
    saveRoutingFile({ "deepseek/v4": "deepseek" }); // scoped side file already present
    const legacy = join(home, "openrouter.json");
    writeFileSync(legacy, `${JSON.stringify({ routing: { "deepseek/v3": "deepinfra" } })}\n`);

    migrateLegacyState();

    // The scoped file wins; the legacy file is left untouched.
    expect(loadRoutingFromFile()).toEqual({ "deepseek/v4": "deepseek" });
    expect(existsSync(legacy)).toBe(true);
  });

  it("is a no-op when there is nothing to migrate", () => {
    expect(() => migrateLegacyState()).not.toThrow();
    expect(loadRoutingFromFile()).toEqual({});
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
    setPin(h.cwd, "deepseek/v3", "deepinfra");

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
    expect(loadPins(h.cwd)).toEqual({ "deepseek/v3": "deepinfra" });
    expect(h.notifications.at(-1)?.message).toContain("deepseek/v3 → deepinfra");

    await h.runCommand("provider", "deepseek/v3");
    expect(loadPins(h.cwd)).toEqual({});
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
