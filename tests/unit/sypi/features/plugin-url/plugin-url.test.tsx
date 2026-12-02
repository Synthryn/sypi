import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../testing.tsx";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { pluginUrlFeature } from "../../../../../apps/sypi/src/features/plugin-url/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  copySink.current = undefined;
});

async function mount(remote: boolean, open: (url: string) => Promise<void>) {
  let ask: ((url: string) => void) | undefined;
  const control = {
    onPluginOpenUrl: (listener: (url: string) => void) => {
      ask = listener;
      return () => undefined;
    },
  } as unknown as RuntimeControl;
  const copied: string[] = [];
  copySink.current = (text) => void copied.push(text);
  const m = await mountFeature(pluginUrlFeature({ control, open, remote: () => remote }), [
    "toasts",
  ]);
  unmount = () => m.view.unmount();
  return { m, copied, ask: (url: string) => ask?.(url) };
}

describe("a package's request to open an address", () => {
  it("hands the address to the system browser on a local session and copies nothing", async () => {
    const opened: string[] = [];
    const { m, copied, ask } = await mount(false, async (url) => void opened.push(url));
    ask("https://vercel.com/team/app");
    await m.settle();
    expect(opened).toEqual(["https://vercel.com/team/app"]);
    expect(copied).toEqual([]);
  });

  it("copies the address instead of opening it over SSH", async () => {
    const opened: string[] = [];
    const { m, copied, ask } = await mount(true, async (url) => void opened.push(url));
    ask("https://vercel.com/team/app");
    await m.settle();
    expect(opened).toEqual([]);
    expect(copied).toEqual(["https://vercel.com/team/app"]);
  });

  it("falls back to copying when the system browser cannot start", async () => {
    const { m, copied, ask } = await mount(false, () => Promise.reject(new Error("no opener")));
    ask("https://vercel.com/team/app");
    await m.settle();
    expect(copied).toEqual(["https://vercel.com/team/app"]);
  });

  it("copies the address again each time the same one is shown", async () => {
    const { m, copied, ask } = await mount(true, async () => undefined);
    ask("https://vercel.com/team/app");
    await m.settle();
    ask("https://vercel.com/team/app");
    await m.settle();
    expect(copied).toEqual(["https://vercel.com/team/app", "https://vercel.com/team/app"]);
  });
});
