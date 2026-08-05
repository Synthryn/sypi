import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RenderContext,
  RenderedRegion,
  SelectItem,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import extension, {
  applyRouting,
  FilterableList,
  loadPins,
  openrouterModels,
  parseProviders,
  refreshProviders,
  resetPinWarnings,
  setPin,
} from "./src/index.ts";
import {
  providerRoutingRoute as buildProviderRoutingRoute,
  nextPin as applyProviderChoice,
} from "./src/settings.ts";

let home = "";
const initialStateRoot = process.env["SYPI_CODING_AGENT_DIR"];

interface TestCommand {
  readonly handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> | void;
}

interface TestRoute {
  readonly category: string;
  currentValue(): string;
}

class TestHost {
  readonly blocks = new Map<string, Readonly<Record<string, unknown>>>();
  readonly commands = new Map<string, TestCommand>();
  readonly handlers = new Map<
    string,
    Array<(event: unknown, ctx: ExtensionCommandContext) => unknown>
  >();
  readonly notifications: string[] = [];
  readonly routes = new Map<string, TestRoute>();

  readonly ctx = {
    cwd: home,
    signal: undefined,
    modelRegistry: {
      getAvailable: () => [
        { id: "deepseek/v3", provider: "openrouter" },
        { id: "claude-opus", provider: "anthropic" },
      ],
    },
    isProjectTrusted: (): boolean => false,
    readScopedSettings: (name: string): Readonly<Record<string, unknown>> | undefined =>
      this.blocks.get(name),
    updateScopedSettings: (
      name: string,
      update: (
        current: Readonly<Record<string, unknown>> | undefined,
      ) => Readonly<Record<string, unknown>>,
    ): Readonly<Record<string, unknown>> => {
      const next = structuredClone(update(this.blocks.get(name)));
      this.blocks.set(name, next);
      return next;
    },
    ui: {
      notify: (message: string): void => {
        this.notifications.push(message);
      },
      theme: { fg: (_color: string, text: string): string => text },
    },
  } as unknown as ExtensionCommandContext;

  readonly api = {
    readRegistrationScopedSettings: (name: string): Readonly<Record<string, unknown>> | undefined =>
      this.blocks.get(name),
    on: (
      event: string,
      handler: (payload: unknown, ctx: ExtensionCommandContext) => unknown,
    ): void => {
      const handlers = this.handlers.get(event) ?? [];
      handlers.push(handler);
      this.handlers.set(event, handlers);
    },
    registerCommand: (name: string, command: TestCommand): void => {
      this.commands.set(name, command);
    },
    registerSettingsRoute: (route: TestRoute & { readonly id: string }): void => {
      this.routes.set(route.id, route);
    },
  } as unknown as ExtensionAPI;

  load(): void {
    extension(this.api);
  }

  async emit(event: string, payload: unknown): Promise<unknown[]> {
    const results: unknown[] = [];
    for (const handler of this.handlers.get(event) ?? [])
      results.push(await handler(payload, this.ctx));
    return results;
  }

  async runCommand(name: string, args = ""): Promise<void> {
    const command = this.commands.get(name);
    if (command === undefined) throw new Error(`missing command ${name}`);
    await command.handler(args, this.ctx);
  }
}

beforeEach(() => {
  // Every test gets an isolated product state directory.
  home = mkdtempSync(join(tmpdir(), "sypi-openrouter-"));
  process.env["SYPI_CODING_AGENT_DIR"] = home;
  resetPinWarnings();
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
  if (initialStateRoot === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = initialStateRoot;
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

describe("pins store (profile-first)", () => {
  it("honors pins set in the active profile's openrouter block", () => {
    expect(loadPins({ pins: { "deepseek/v3": "deepinfra" } })).toEqual({
      "deepseek/v3": "deepinfra",
    });
  });

  it("setPin writes the profile block, preserving other profile settings", () => {
    const host = new TestHost();
    host.blocks.set("openrouter", { pins: { "a/b": "x" }, retained: true });
    setPin(host.ctx, "deepseek/v3", "deepinfra");
    expect(host.blocks.get("openrouter")).toEqual({
      pins: { "a/b": "x", "deepseek/v3": "deepinfra" },
      retained: true,
    });
  });

  it("keeps a present-but-empty profile block empty", () => {
    const host = new TestHost();
    host.blocks.set("openrouter", { pins: { "deepseek/v3": "deepinfra" } });
    setPin(host.ctx, "deepseek/v3", undefined);
    expect(host.blocks.get("openrouter")).toEqual({ pins: {} });
  });

  it("warns once and falls back to no pins on a malformed pins value", () => {
    const warned: string[] = [];
    const warn = (message: string): void => {
      warned.push(message);
    };
    expect(loadPins({ pins: "not-an-object" }, warn)).toEqual({});
    expect(loadPins({ pins: "not-an-object" }, warn)).toEqual({});
    expect(warned).toHaveLength(1); // one notice per session
    expect(warned[0]).toContain("openrouter.pins");
  });

  it("creates the active profile on first write", () => {
    const host = new TestHost();
    setPin(host.ctx, "deepseek/v3", "deepinfra");
    expect(loadPins(host.blocks.get("openrouter"))).toEqual({ "deepseek/v3": "deepinfra" });
    setPin(host.ctx, "deepseek/v3", undefined);
    expect(loadPins(host.blocks.get("openrouter"))).toEqual({});
  });
});

describe("secret handling", () => {
  it("never surfaces an api key placed in the profile — only pins are read", () => {
    // A secret must NEVER be read from the profile; the config reader only knows `pins`.
    const cfg = loadPins({
      pins: { "deepseek/v3": "deepinfra" },
      apiKey: "sk-should-be-ignored",
    });
    expect(cfg).toEqual({ "deepseek/v3": "deepinfra" });
    expect(JSON.stringify(cfg)).not.toContain("sk-should-be-ignored");
  });
});

describe("retired state is ignored", () => {
  it("does not read or change retired pin files", () => {
    const rootFile = join(home, "openrouter.json");
    const sideFile = join(home, "openrouter", "routing.json");
    const rootBytes = `${JSON.stringify({ routing: { "deepseek/v3": "deepinfra" } })}\n`;
    const sideBytes = `${JSON.stringify({ routing: { "deepseek/v4": "deepseek" } })}\n`;
    writeFileSync(rootFile, rootBytes);
    mkdirSync(join(home, "openrouter"));
    writeFileSync(sideFile, sideBytes);

    const host = new TestHost();
    expect(loadPins(undefined)).toEqual({});
    setPin(host.ctx, "deepseek/v5", "together");

    expect(loadPins(host.blocks.get("openrouter"))).toEqual({ "deepseek/v5": "together" });
    expect(readFileSync(rootFile, "utf8")).toBe(rootBytes);
    expect(readFileSync(sideFile, "utf8")).toBe(sideBytes);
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

describe("Settings provider-routing facts", () => {
  it("is cached-first and reports pin scope without fetching", () => {
    const route = buildProviderRoutingRoute("deepseek/v3", { "deepseek/v3": "deepinfra" }, [
      "together",
      "deepinfra",
      "deepinfra",
    ]);
    expect(route).toMatchObject({
      category: "models",
      id: "provider-routing",
      pin: "deepinfra",
      scope: "active profile",
      source: "cached",
    });
    expect(route.providers).toEqual([
      { slug: "deepinfra", selected: true },
      { slug: "together", selected: false },
    ]);
  });

  it("automatic clears only the selected model pin", () => {
    expect(
      applyProviderChoice(
        { "deepseek/v3": "deepinfra", "meta/llama": "together" },
        "deepseek/v3",
        "automatic",
      ),
    ).toEqual({ "meta/llama": "together" });
  });
});

describe("extension wiring", () => {
  it("registers one public Models route while keeping the bare command as migration help", async () => {
    const h = new TestHost();
    h.load();

    const route = h.routes.get("extension-provider-routing");
    expect(route?.category).toBe("models");
    expect(route?.currentValue()).toBe("automatic · profile");

    await h.runCommand("provider");
    expect(h.notifications.at(-1)).toContain("/settings models");
  });

  it("refreshes explicitly and retains cached choices on a failed catalog request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("offline", { status: 503 })),
    );
    const result = await refreshProviders();
    expect(result.providers).toEqual([]);
    expect(result.error).toContain("503");
  });

  it("before_provider_request injects only when a pin matches", async () => {
    const h = new TestHost();
    h.load();
    setPin(h.ctx, "deepseek/v3", "deepinfra");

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
    const h = new TestHost();
    h.load();
    const [result] = await h.emit("before_provider_request", {
      type: "before_provider_request",
      payload: { model: "deepseek/v3" },
    });
    expect(result).toBeUndefined();
  });

  it("uses only the host-resolved scoped settings projection", async () => {
    const h = new TestHost();
    h.load();
    h.blocks.set("openrouter", { pins: { "deepseek/v3": "global" } });
    const [global] = await h.emit("before_provider_request", {
      type: "before_provider_request",
      payload: { model: "deepseek/v3" },
    });
    expect(global).toMatchObject({ provider: { only: ["global"] } });

    h.blocks.set("openrouter", { pins: { "deepseek/v3": "trusted-project" } });
    const [trustedProject] = await h.emit("before_provider_request", {
      type: "before_provider_request",
      payload: { model: "deepseek/v3" },
    });
    expect(trustedProject).toMatchObject({ provider: { only: ["trusted-project"] } });
  });

  it("/provider fast-path sets and clears a pin", async () => {
    const h = new TestHost();
    h.load();

    await h.runCommand("provider", "deepseek/v3 deepinfra");
    expect(loadPins(h.blocks.get("openrouter"))).toEqual({ "deepseek/v3": "deepinfra" });
    expect(h.notifications.at(-1)).toContain("deepseek/v3 → deepinfra");

    await h.runCommand("provider", "deepseek/v3");
    expect(loadPins(h.blocks.get("openrouter"))).toEqual({});
    expect(h.notifications.at(-1)).toContain("(auto)");
  });
});

describe("FilterableList type-to-filter", () => {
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

  it("publishes pointer rows and activates the same filtered choice", () => {
    const { list, filter } = make();
    let chosen: string | undefined;
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region): void => {
        regions.push(region);
      },
      offset: (rows, columns = 0): RenderContext => ({
        publish: (region): void => {
          regions.push({ ...region, row: region.row + rows, column: region.column + columns });
        },
        offset: context.offset,
      }),
    };
    list.onSelect = (item): void => {
      chosen = item.value;
    };
    filter.handleInput("t");
    filter.render(80, context);
    expect(regions).toHaveLength(1);
    expect(regions[0]?.row).toBe(1);
    regions[0]?.handlePointer({ kind: "activate", column: 1, row: 1 });
    expect(chosen).toBe("together");
  });
});
