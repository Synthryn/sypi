import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, SelectListTheme } from "@earendil-works/pi-tui";
import { resetOpenBoards } from "../../core/tui/board.ts";
import { type FormStep, runForm } from "../../core/tui/index.ts";

/** Identity SelectListTheme so the anchored pick builds without a live theme. */
const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

interface FakeOpts {
  /** Queued `ctx.ui.input` results — a string submits, undefined is escape. */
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
      theme: undefined,
      keybindings: undefined,
      done: (result: string | undefined) => void,
    ) => Component,
    _options: { overlay?: boolean },
  ): Promise<string | undefined> =>
    new Promise((resolve) => {
      const component = factory(undefined, undefined, undefined, resolve);
      const drive = drives.shift();
      drive?.(component);
    });
  return { ui: { input, custom } } as unknown as Pick<ExtensionContext, "ui">;
}

const enter = (c: Component): void => c.handleInput?.("\r");
const escape = (c: Component): void => c.handleInput?.("\x1b");

describe("core/tui/form runForm", () => {
  afterEach(() => {
    resetOpenBoards();
  });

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
    expect(titles).toEqual(["port", "port — digits only"]);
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
