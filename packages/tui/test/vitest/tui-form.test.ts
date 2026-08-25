import { describe, expect, it } from "vitest";
import type { ExtensionContext, Theme } from "@synthryn/sypi-coding-agent";
import type { Component, SelectListTheme } from "@synthryn/sypi-tui";
import { type FormStep, runForm } from "../../../coding-agent/src/core/tui/selection.ts";

/** Identity SelectListTheme so the anchored pick builds without a live theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

/** Identity host Theme so an anchored pick's mount binds without a live theme. */
const IDENTITY_HOST_THEME = {
  fg: (_color: string, text: string): string => text,
  bg: (_color: string, text: string): string => text,
  bold: (text: string): string => text,
} as unknown as Theme;

/** Identity Theme so a centered form's frame paints its glyphs verbatim. */
const IDENTITY_THEME = {
  fg: (_role: string, text: string): string => text,
  bg: (_role: string, text: string): string => text,
  bold: (text: string): string => text,
} as unknown as Theme;

/**
 * A ctx whose `ui.custom` mounts a centered step against an identity theme and a
 * spy `tui.requestRender`, capturing the built component so the test can drive
 * keys into the framed `Input`/pick directly.
 */
function centeredCtx(): {
  ctx: Pick<ExtensionContext, "ui">;
  mounted: () => Component;
  renders: () => number;
} {
  let component: Component | undefined;
  let count = 0;
  const tui = {
    requestRender: (): void => {
      count += 1;
    },
  };
  const custom = (
    factory: (
      tui: { requestRender: () => void },
      theme: Theme,
      keybindings: undefined,
      done: (result: string | undefined) => void,
    ) => Component,
    _options: unknown,
  ): Promise<string | undefined> =>
    new Promise((resolve) => {
      component = factory(tui, IDENTITY_THEME, undefined, resolve);
    });
  const ctx = { ui: { notify: (): void => {}, custom } } as unknown as Pick<ExtensionContext, "ui">;
  return {
    ctx,
    mounted: (): Component => {
      if (component === undefined) throw new Error("centered step not mounted");
      return component;
    },
    renders: (): number => count,
  };
}

interface FakeOpts {
  /** Queued `ctx.ui.input` results. A string submits; undefined is escape. */
  readonly inputs?: (string | undefined)[];
  /** Queued drivers for each `ctx.ui.custom` mount (pick/confirm steps). */
  readonly drives?: ((component: Component) => void)[];
  /** Records each input prompt title (to observe validation re-prompts). */
  readonly titles?: string[];
}

/** A ctx whose `ui.input` replays a queue and whose `ui.custom` drives the pick. */
function formCtx(opts: FakeOpts): Pick<ExtensionContext, "ui"> {
  const inputs = [...(opts.inputs ?? [])];
  const drives = [...(opts.drives ?? [])];
  const input = (title: string): Promise<string | undefined> => {
    opts.titles?.push(title);
    return Promise.resolve(inputs.shift());
  };
  const custom = (
    factory: (
      tui: undefined,
      theme: Theme,
      keybindings: undefined,
      done: (result: string | undefined) => void,
    ) => Component,
    _options: { overlay?: boolean },
  ): Promise<string | undefined> =>
    new Promise((resolve) => {
      const component = factory(undefined, IDENTITY_HOST_THEME, undefined, resolve);
      const drive = drives.shift();
      drive?.(component);
    });
  return { ui: { input, custom } } as unknown as Pick<ExtensionContext, "ui">;
}

const enter = (c: Component): void => c.handleInput?.("\r");
const escape = (c: Component): void => c.handleInput?.("\x1b");

describe("core/tui/form runForm", () => {
  it("collects each step's value under its key, in order", async () => {
    const steps: FormStep[] = [
      { kind: "input", key: "name", title: "name" },
      { kind: "input", key: "email", title: "email" },
    ];
    const ctx = formCtx({ inputs: ["ada", "ada@x.io"] });
    const result = await runForm(ctx, steps);
    expect(result).toEqual({ aborted: false, values: { name: "ada", email: "ada@x.io" } });
  });

  it("escape anywhere aborts the whole flow — nothing committed, later steps skipped", async () => {
    const later: string[] = [];
    const steps: FormStep[] = [
      { kind: "input", key: "name", title: "name" },
      {
        kind: "input",
        key: "email",
        title: "email",
        validate: (v) => {
          later.push(v);
          return undefined;
        },
      },
    ];
    const ctx = formCtx({ inputs: [undefined, "never"] });
    const result = await runForm(ctx, steps);
    expect(result).toEqual({ aborted: true });
    expect(later).toEqual([]); // the second step never ran
  });

  it("re-prompts an input until validation passes, appending the reason", async () => {
    const titles: string[] = [];
    const steps: FormStep[] = [
      {
        kind: "input",
        key: "port",
        title: "port",
        validate: (v) => (/^\d+$/.test(v) ? undefined : "digits only"),
      },
    ];
    const ctx = formCtx({ inputs: ["abc", "8080"], titles });
    const result = await runForm(ctx, steps);
    expect(result).toEqual({ aborted: false, values: { port: "8080" } });
    expect(titles).toEqual(["port", "port - digits only"]);
  });

  it("resolves a pick step to the hovered item's value on enter", async () => {
    const steps: FormStep[] = [
      {
        kind: "pick",
        key: "tier",
        title: "tier",
        items: [
          { value: "pro", label: "pro" },
          { value: "free", label: "free" },
        ],
      },
    ];
    const ctx = formCtx({ drives: [enter] });
    const result = await runForm(ctx, steps, FAKE_LIST_THEME);
    expect(result).toEqual({ aborted: false, values: { tier: "pro" } });
  });

  it("resolves a confirm step to the yes value on enter", async () => {
    const steps: FormStep[] = [{ kind: "confirm", key: "sure", title: "delete?" }];
    const ctx = formCtx({ drives: [enter] });
    const result = await runForm(ctx, steps, FAKE_LIST_THEME);
    expect(result).toEqual({ aborted: false, values: { sure: "yes" } });
  });

  it("aborts the flow when a pick is escaped", async () => {
    const steps: FormStep[] = [
      { kind: "input", key: "name", title: "name" },
      { kind: "pick", key: "tier", title: "tier", items: [{ value: "pro", label: "pro" }] },
    ];
    const ctx = formCtx({ inputs: ["ada"], drives: [escape] });
    const result = await runForm(ctx, steps, FAKE_LIST_THEME);
    expect(result).toEqual({ aborted: true });
  });
});

describe("core/tui/form runForm centered", () => {
  it("renders a text input framed with the step title and submits a valid value", async () => {
    const steps: FormStep[] = [
      {
        kind: "input",
        key: "name",
        title: "server name",
        validate: (v) => (v === "" ? "name required" : undefined),
      },
    ];
    const h = centeredCtx();
    const done = runForm(h.ctx, steps, FAKE_LIST_THEME, "centered");
    await Promise.resolve(); // let the mount settle
    const component = h.mounted();
    // Framed as a centered card carrying the step title on its top rule.
    expect(component.render(60).join("\n")).toContain("server name");
    component.handleInput?.("g");
    component.handleInput?.("h");
    component.handleInput?.("\r"); // submit
    expect(await done).toEqual({ aborted: false, values: { name: "gh" } });
  });

  it("rejects an invalid input in place (redraw via requestRender), then esc aborts", async () => {
    const seen: string[] = [];
    const steps: FormStep[] = [
      {
        kind: "input",
        key: "name",
        title: "name",
        validate: (v) => {
          seen.push(v);
          return v.length < 2 ? "too short" : undefined;
        },
      },
    ];
    const h = centeredCtx();
    const done = runForm(h.ctx, steps, FAKE_LIST_THEME, "centered");
    await Promise.resolve();
    const component = h.mounted();
    component.handleInput?.("x");
    component.handleInput?.("\r"); // Rejected. Stays mounted and requests a redraw.
    expect(seen).toEqual(["x"]);
    expect(h.renders()).toBeGreaterThan(0);
    component.handleInput?.("\x1b"); // esc aborts the whole flow
    expect(await done).toEqual({ aborted: true });
  });

  it("threads height to a centered pick step and resolves the chosen value", async () => {
    const steps: FormStep[] = [
      {
        kind: "pick",
        key: "transport",
        title: "transport",
        items: [
          { value: "stdio", label: "stdio" },
          { value: "http", label: "http" },
        ],
      },
    ];
    const h = centeredCtx();
    const done = runForm(h.ctx, steps, FAKE_LIST_THEME, "centered");
    await Promise.resolve();
    h.mounted().handleInput?.("\r"); // enter on the first row
    expect(await done).toEqual({ aborted: false, values: { transport: "stdio" } });
  });
});
