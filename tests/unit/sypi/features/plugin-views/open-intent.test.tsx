import { afterEach, describe, expect, it } from "vitest";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
import {
  parseIntent,
  runIntent,
} from "../../../../../apps/sypi/src/features/plugin-views/intents.ts";

const idle: Feature = { id: "idle", install: () => () => undefined };

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function setup(
  remote: boolean,
  open: (url: string) => Promise<void>,
  outcome: "copied" | "sent" = "copied",
) {
  const m = await mountFeature(idle, []);
  unmount = () => m.view.unmount();
  const copied: string[] = [];
  const pending: { current: string | undefined } = { current: undefined };
  const press = (url: string, packageId: string) => {
    const intent = parseIntent(`client:open:${url}`);
    if (intent === undefined) throw new Error("not an intent");
    return runIntent(intent, {
      client: m.client,
      actions: m.actions,
      copy: (text, then) => {
        copied.push(text);
        then?.({ kind: outcome });
      },
      labels: m.config.get().pluginViews,
      packageId,
      payloads: new Map(),
      readText: async () => ({ ok: false as const, reason: "none" }),
      pending,
      open,
      remote: () => remote,
    });
  };
  return { press, copied };
}

describe("a package's open button", () => {
  it("asks once per site, then opens it in the browser and stays allowed for that site", async () => {
    const opened: string[] = [];
    const { press, copied } = await setup(false, async (url) => void opened.push(url));
    const url = "https://vercel.com/team/app/1";
    expect(await press(url, "deploy-a")).toContain("asks to open https://vercel.com");
    expect(opened).toEqual([]);
    expect(await press(url, "deploy-a")).toContain("Opening https://vercel.com");
    expect(opened).toEqual([url]);
    // The same site needs no second press; another site does.
    expect(await press("https://vercel.com/other", "deploy-a")).toContain("Opening");
    expect(await press("https://netlify.com/x", "deploy-a")).toContain("asks to open");
    expect(opened).toHaveLength(2);
    expect(copied).toEqual([]);
  });

  it("is allowed per package: another package asks again", async () => {
    const opened: string[] = [];
    const { press } = await setup(false, async (url) => void opened.push(url));
    await press("https://example.com/a", "deploy-b");
    await press("https://example.com/a", "deploy-b");
    expect(await press("https://example.com/a", "market-b")).toContain("asks to open");
  });

  it("copies the address instead of opening it over SSH, or when no browser starts", async () => {
    const opened: string[] = [];
    const remote = await setup(true, async (url) => void opened.push(url));
    await remote.press("https://remote.example/x", "deploy-c");
    expect(await remote.press("https://remote.example/x", "deploy-c")).toContain(
      "Copied the address: https://remote.example/x",
    );
    expect(opened).toEqual([]);
    expect(remote.copied).toEqual(["https://remote.example/x"]);
    await unmount?.();
    const broken = await setup(false, () => Promise.reject(new Error("no opener")));
    await broken.press("https://broken.example/x", "deploy-d");
    expect(await broken.press("https://broken.example/x", "deploy-d")).toContain("Copied");
    expect(broken.copied).toEqual(["https://broken.example/x"]);
  });

  it("does not claim a copy the terminal never confirmed", async () => {
    const unsure = await setup(true, () => Promise.resolve(), "sent");
    await unsure.press("https://unsure.example/x", "deploy-e");
    const said = await unsure.press("https://unsure.example/x", "deploy-e");
    expect(said).toContain("https://unsure.example/x");
    expect(said).not.toContain("Copied");
  });

  it("refuses addresses the host would refuse, without asking", async () => {
    const opened: string[] = [];
    const { press } = await setup(false, async (url) => void opened.push(url));
    for (const url of [
      "http://example.com/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@example.com/",
      "not a url",
    ])
      expect(await press(url, "deploy-e")).toBe("That request is not available here");
    expect(opened).toEqual([]);
  });

  it("is an intent only with a verb and an address", () => {
    expect(parseIntent("client:open:https://a.example/x?y=1")).toMatchObject({
      verb: "open",
      text: "https://a.example/x?y=1",
    });
    expect(parseIntent("client:open:")).toBeUndefined();
  });
});
