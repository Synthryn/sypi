import { afterEach, describe, expect, it } from "vitest";
import type { PluginOpenFile, RuntimeControl } from "../../runtime/control.ts";
import { PANES_NVIM } from "../panes/model.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { pluginEditorFeature } from "./index.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  let ask: ((request: PluginOpenFile) => void) | undefined;
  const control = {
    onPluginOpenFile: (listener: (request: PluginOpenFile) => void) => {
      ask = listener;
      return () => undefined;
    },
  } as unknown as RuntimeControl;
  const opened: (string | undefined)[] = [];
  const m = await mountFeature(pluginEditorFeature({ control }), [], {
    settings,
    before: ({ actions }) => {
      actions.provide({
        id: PANES_NVIM,
        title: "Open Neovim",
        run: (argument) => void opened.push(argument),
      });
    },
  });
  unmount = () => m.view.unmount();
  return { m, opened, ask: (request: PluginOpenFile) => ask?.(request) };
}

describe("a package's request to open a file", () => {
  it("runs the editor pane's action with the path and the line", async () => {
    const { opened, ask } = await mount();
    ask({ path: "/work/project/src/a.ts", line: 12 });
    ask({ path: "/work/project/README.md" });
    expect(opened).toEqual(["/work/project/src/a.ts:12", "/work/project/README.md"]);
  });

  it("leaves out the line when the setting is off, and opens nothing when the feature is off", async () => {
    const { m, opened, ask } = await mount();
    m.config.set(configWith({ pluginEditor: { line: false } }));
    ask({ path: "/work/project/src/a.ts", line: 12 });
    m.config.set(configWith({ pluginEditor: { enabled: false } }));
    ask({ path: "/work/project/src/b.ts", line: 3 });
    expect(opened).toEqual(["/work/project/src/a.ts"]);
  });
});
