import {
  visibleWidth,
  type PointerIntent,
  type RenderContext,
  type RenderedRegion,
} from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import {
  SettingsModelsComponent,
  type SettingsModelFact,
  type SettingsModelsRefresh,
} from "../src/modes/interactive/components/settings-models.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const FIRST: SettingsModelFact = {
  provider: "local",
  id: "small",
  label: "Local small",
  contextWindow: 200_000,
  cost: { input: 0.25, output: 1.25 },
  reasoning: true,
  input: ["text", "image"],
};
const SECOND: SettingsModelFact = {
  provider: "remote",
  id: "large",
  label: "Remote large",
  contextWindow: 1_000_000,
};

function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolveValue: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolveValue = resolve;
  });
  return {
    promise,
    resolve: (value) => resolveValue?.(value),
  };
}

function text(component: SettingsModelsComponent, width: number, context?: RenderContext): string {
  return component.render(width, context).join("\n");
}

function pointerContext(regions: RenderedRegion[]): RenderContext {
  const context: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => context,
  };
  return context;
}

const activate: PointerIntent = { kind: "activate", column: 1, row: 1 };

describe("settings models", () => {
  beforeEach(() => initTheme("dark"));

  it("starts with cached facts and refreshes only on an explicit action", async () => {
    const request = deferred<SettingsModelsRefresh>();
    const calls: AbortSignal[] = [];
    const component = new SettingsModelsComponent({
      source: {
        snapshot: () => [FIRST],
        refresh: ({ signal }) => {
          calls.push(signal);
          return request.promise;
        },
      },
      active: FIRST,
      select: async () => undefined,
      close: () => undefined,
    });

    component.handleInput("\u001b[B");
    component.handleInput("\r");
    expect(text(component, 80)).toContain("Local small");
    expect(text(component, 80)).toContain("200k context");
    expect(text(component, 80)).toContain("reasoning");
    expect(calls).toEqual([]);
    component.handleInput("\r");
    expect(text(component, 80)).toContain("refreshing");
    expect(calls).toHaveLength(1);
    request.resolve({ models: [FIRST, SECOND] });
    await request.promise;
    await Promise.resolve();
    expect(text(component, 80)).toContain("Remote large");
    expect(text(component, 80)).toContain("catalog refreshed");
    component.handleInput("\u001b[B");
  });

  it("keeps navigation cancellable while refresh is in flight", () => {
    const pending = deferred<SettingsModelsRefresh>();
    let closed = 0;
    let signal: AbortSignal | undefined;
    const component = new SettingsModelsComponent({
      source: {
        snapshot: () => [],
        refresh: (options) => {
          signal = options.signal;
          return pending.promise;
        },
      },
      select: async () => undefined,
      close: () => {
        closed += 1;
      },
    });

    component.handleInput("\r");
    component.handleInput("\u001b");
    expect(signal?.aborted).toBe(true);
    expect(closed).toBe(1);
  });

  it("routes pointer and keyboard model choices through the same selected model action", async () => {
    const selected: string[] = [];
    const component = new SettingsModelsComponent({
      source: {
        snapshot: () => [FIRST, SECOND],
        refresh: async () => ({ models: [FIRST, SECOND] }),
      },
      active: FIRST,
      select: async (model) => {
        selected.push(`${model.provider}/${model.id}`);
      },
      close: () => undefined,
    });
    const regions: RenderedRegion[] = [];
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    text(component, 160, pointerContext(regions));
    const target = regions.find((region) => region.id === "settings-item-model:remote/large");
    expect(target).toBeDefined();
    target?.handlePointer(activate);
    await Promise.resolve();
    expect(selected).toEqual(["remote/large"]);

    const keyboard = new SettingsModelsComponent({
      source: {
        snapshot: () => [FIRST, SECOND],
        refresh: async () => ({ models: [FIRST, SECOND] }),
      },
      active: FIRST,
      select: async (model) => {
        selected.push(`${model.provider}/${model.id}`);
      },
      close: () => undefined,
    });
    keyboard.handleInput("\u001b[B");
    keyboard.handleInput("\r");
    for (let index = 0; index < 3; index += 1) keyboard.handleInput("\u001b[B");
    keyboard.handleInput("\r");
    await Promise.resolve();
    expect(selected).toEqual(["remote/large", "remote/large"]);
  });

  it("keeps roles truthful and width-safe at 20, 80, and 160 columns", () => {
    const component = new SettingsModelsComponent({
      source: {
        snapshot: () => [FIRST],
        refresh: async () => ({ models: [FIRST], error: "offline" }),
      },
      active: FIRST,
      select: async () => undefined,
      close: () => undefined,
    });
    for (const width of [20, 80, 160]) {
      const lines = component.render(width);
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      expect(lines.join("\n")).toContain("current model");
    }
    for (const width of [80, 160]) {
      expect(component.render(width).join("\n")).toContain("local/small");
    }
  });

  it("fills the Settings submenu viewport without dropping its bottom border", () => {
    const component = new SettingsModelsComponent({
      source: {
        snapshot: () => [FIRST, SECOND],
        refresh: async () => ({ models: [FIRST, SECOND] }),
      },
      active: FIRST,
      select: async () => undefined,
      close: () => undefined,
    });

    for (const width of [80, 120]) {
      const lines = component.renderViewport(width, 32);
      expect(lines).toHaveLength(32);
      expect(lines.at(-1)).toContain("─");
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    }
  });

  it("shows provider readiness and routes sign-in from the same browser", () => {
    const logins: string[] = [];
    const component = new SettingsModelsComponent({
      source: {
        snapshot: () => [FIRST],
        refresh: async () => ({ models: [FIRST] }),
      },
      providers: [
        {
          id: "anthropic",
          label: "Anthropic",
          configured: false,
          auth: "oauth",
          modelCount: 0,
          loginAvailable: true,
        },
      ],
      loginProvider: (provider) => logins.push(provider),
      select: async () => undefined,
      close: () => undefined,
    });

    const regions: RenderedRegion[] = [];
    const rendered = text(component, 120, pointerContext(regions));
    expect(rendered).toContain("Anthropic");
    expect(rendered).toContain("sign in");
    regions
      .find((region) => region.id === "settings-item-provider:anthropic")
      ?.handlePointer(activate);
    expect(logins).toEqual(["anthropic"]);
  });

  it("keeps provider scopes beside models and switches pane focus on wide terminals", async () => {
    const selected: string[] = [];
    const component = new SettingsModelsComponent({
      source: {
        snapshot: () => [FIRST, SECOND],
        refresh: async () => ({ models: [FIRST, SECOND] }),
      },
      providers: [
        {
          id: "local",
          label: "Local",
          configured: true,
          auth: "environment",
          modelCount: 1,
          loginAvailable: false,
        },
        {
          id: "remote",
          label: "Remote",
          configured: true,
          auth: "api key",
          modelCount: 1,
          loginAvailable: false,
        },
      ],
      active: FIRST,
      select: async (model) => {
        selected.push(`${model.provider}/${model.id}`);
      },
      close: () => undefined,
    });
    const regions: RenderedRegion[] = [];

    const initial = text(component, 120, pointerContext(regions));
    expect(initial).toContain("providers & scopes · focused");
    expect(initial).toContain("models · all providers");
    expect(initial).toContain("Local");
    expect(initial).toContain("Remote large");
    expect(initial).toContain("reasoning · vision · 200k ctx");
    expect(initial).toContain("Local · 1 model");
    expect(initial).toContain("connected");

    component.handleInput("\t");
    expect(text(component, 120)).toContain("models · all providers · focused");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    await Promise.resolve();
    expect(selected).toEqual(["remote/large"]);

    component.handleInput("\u001b[Z");
    expect(text(component, 120)).toContain("providers & scopes · focused");
  });

  it("preserves the drill-down flow below the wide split threshold", () => {
    const component = new SettingsModelsComponent({
      source: {
        snapshot: () => [FIRST, SECOND],
        refresh: async () => ({ models: [FIRST, SECOND] }),
      },
      providers: [
        {
          id: "remote",
          label: "Remote",
          configured: true,
          auth: "api key",
          modelCount: 1,
          loginAvailable: false,
        },
      ],
      select: async () => undefined,
      close: () => undefined,
    });

    const narrow = text(component, 80);
    expect(narrow).toContain("models & providers");
    expect(narrow).not.toContain("providers & scopes");
    component.handleInput("\u001b[B");
    component.handleInput("\r");
    expect(text(component, 80)).toContain("models · all providers");
    expect(text(component, 80)).not.toContain("providers & scopes");
  });
});
