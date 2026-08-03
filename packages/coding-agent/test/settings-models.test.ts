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

const FIRST: SettingsModelFact = { provider: "local", id: "small", label: "Local small" };
const SECOND: SettingsModelFact = { provider: "remote", id: "large", label: "Remote large" };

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

    for (let index = 0; index < 3; index += 1) component.handleInput("\u001b[B");
    expect(text(component, 80)).toContain("cached model facts");
    expect(calls).toEqual([]);
    component.handleInput("r");
    expect(text(component, 80)).toContain("refreshing");
    expect(calls).toHaveLength(1);
    request.resolve({ models: [FIRST, SECOND] });
    await request.promise;
    await Promise.resolve();
    expect(text(component, 80)).toContain("Remote large");
    for (let index = 0; index < 4; index += 1) component.handleInput("\u001b[B");
    expect(text(component, 80)).toContain("catalog refreshed");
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

    component.handleInput("r");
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
    for (let index = 0; index < 6; index += 1) keyboard.handleInput("\u001b[B");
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
      expect(lines.join("\n")).toContain("Role");
    }
    for (const width of [80, 160]) {
      expect(component.render(width).join("\n")).toContain("runtime-managed");
    }
  });
});
