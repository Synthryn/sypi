import { afterEach, describe, expect, it } from "vitest";
import type {
  PluginOpenFile,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { PANES_NVIM } from "../../../../../apps/sypi/src/features/panes/model.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { pluginEditorFeature } from "../../../../../apps/sypi/src/features/plugin-editor/index.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(settings: Record<string, Record<string, unknown>> = {}, refusal?: string) {
  let ask: ((request: PluginOpenFile) => void) | undefined;
  const control = {
    onPluginOpenFile: (listener: (request: PluginOpenFile) => void) => {
      ask = listener;
      return () => undefined;
    },
  } as unknown as RuntimeControl;
  const opened: (string | undefined)[] = [];
  const editor = pluginEditorFeature({ control });
  const both: Feature = {
    id: "plugin-editor-test",
    install(context) {
      const stops = [toastsFeature.install(context), editor.install(context)];
      return () => stops.toReversed().forEach((stop) => stop());
    },
  };
  const m = await mountFeature(both, ["toasts"], {
    settings,
    before: ({ actions }) => {
      actions.provide({
        id: PANES_NVIM,
        title: "Open Neovim",
        run: (argument) => {
          opened.push(argument);
          return refusal === undefined ? { ok: true } : { ok: false, reason: refusal };
        },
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

  it("says so in a toast when the editor pane refuses to open the file", async () => {
    const { m, ask } = await mount({}, "no editor is installed");
    ask({ path: "/work/project/src/a.ts" });
    await m.settle();
    expect(m.view.frame()).toContain("no editor is installed");
  });
});
