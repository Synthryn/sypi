import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryDestinations,
  type DestinationsSource,
} from "../../../../../apps/sypi/src/runtime/destinations.ts";
import { mountFeature } from "../testing.tsx";
import {
  PLUGIN_CREDENTIALS_OPEN,
  pluginCredentialsFeature,
} from "../../../../../apps/sypi/src/features/plugin-credentials/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const FORGEJO = {
  id: "forgejo-api",
  url: "https://git.example.invalid/api/v1/",
  method: "GET",
  allowPrivateAddresses: false,
  loopbackDevelopment: false,
  credentialReference: "forgejo",
} as const;

async function mount(
  source: DestinationsSource,
  settings: Record<string, Record<string, unknown>> = {},
  slotIds: readonly string[] = ["settings.section.git-and-destinations", "palette"],
) {
  const m = await mountFeature(pluginCredentialsFeature({ source }), slotIds, {
    settings,
    columns: 100,
  });
  unmount = () => m.view.unmount();
  await m.settle();
  return m;
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

const type = async (m: Mounted, text: string) => {
  await m.view.user.press(m.view.getByRole("textbox"));
  await m.view.user.keyboard(text);
  await m.settle();
};
async function withDestination(): Promise<DestinationsSource> {
  const source = inMemoryDestinations();
  await source.save(FORGEJO);
  await source.save({ ...FORGEJO, id: "forgejo-web" });
  await source.save({ ...FORGEJO, id: "plain", credentialReference: null });
  return source;
}

describe("plugin tokens", () => {
  it("the sheet opens with the first token field ready for typing", async () => {
    const m = await mount(await withDestination(), { pluginCredentials: { maskGlyph: "*" } }, [
      "palette",
    ]);
    await m.actions.run(PLUGIN_CREDENTIALS_OPEN);
    await m.settle();
    await m.view.user.keyboard("hunter2");
    await m.settle();
    expect(m.view.frame()).toContain("*******");
  });

  it("opens as a sheet from the palette action and closes again", async () => {
    const m = await mount(await withDestination(), {}, ["palette"]);
    await m.actions.run(PLUGIN_CREDENTIALS_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Used by forgejo-api");
    await press(m, /^Close$/u);
    expect(m.view.frame()).not.toContain("Used by forgejo-api");
  });

  it("works over a source that only answers property reads, as the workspace switch hands one", async () => {
    const source = await withDestination();
    const followed = new Proxy({} as DestinationsSource, {
      get: (_target, key) => Reflect.get(source, key),
    });
    const m = await mount(followed);
    expect(m.view.frame()).toContain("not set");
    expect(m.view.frame()).not.toContain("does not keep plugin tokens");
  });

  it("lists each referenced credential once with its destinations and a not-set chip", async () => {
    const m = await mount(await withDestination());
    const frame = m.view.frame();
    expect(frame).toContain("forgejo");
    expect(frame).toContain("Used by forgejo-api, forgejo-web");
    expect(frame).toContain("not set");
    expect(frame).not.toContain("plain");
  });

  it("stores a typed token masked, flips to stored, and clears it again", async () => {
    const source = await withDestination();
    const sent: unknown[] = [];
    const m = await mount({
      ...source,
      setCredential: (reference, value, scheme) => {
        sent.push([reference, value, scheme]);
        return (
          source.setCredential?.(reference, value, scheme) ?? Promise.reject(new Error("none"))
        );
      },
    });
    await type(m, "abc123");
    expect(m.view.frame()).not.toContain("abc123");
    expect(m.view.frame()).toContain("••••••");
    await press(m, /Sent as: token/u);
    await press(m, /Save token/u);
    expect(sent).toEqual([["forgejo", "abc123", "Bearer"]]);
    expect(m.view.frame()).toContain("stored");
    expect(m.view.frame()).not.toContain("not set");
    expect(m.view.frame()).toContain("Token saved");
    expect(m.view.frame()).not.toContain("••••••");

    await press(m, /Clear token/u);
    expect(m.view.frame()).toContain("not set");
    expect(m.view.frame()).toContain("Token cleared");
  });

  it("pressing the scheme button walks through token, Bearer, Bot, Token token=, plain and the bare X-API-Key and X-Subscription-Token headers", async () => {
    const source = await withDestination();
    const sent: unknown[] = [];
    const m = await mount({
      ...source,
      setCredential: (reference, value, scheme) => {
        sent.push([reference, value, scheme]);
        return (
          source.setCredential?.(reference, value, scheme) ?? Promise.reject(new Error("none"))
        );
      },
    });
    await type(m, "abc123");
    await press(m, /Sent as: token/u);
    await press(m, /Sent as: Bearer/u);
    expect(m.view.frame()).toContain("Sent as: Bot");
    await press(m, /Sent as: Bot/u);
    expect(m.view.frame()).toContain("Sent as: Token token=");
    await press(m, /Sent as: Token token=/u);
    expect(m.view.frame()).toContain("Sent as: plain");
    await press(m, /Sent as: plain/u);
    expect(m.view.frame()).toContain("Sent as: X-API-Key");
    await press(m, /Sent as: X-API-Key/u);
    expect(m.view.frame()).toContain("Sent as: X-Subscription-Token");
    await press(m, /Save token/u);
    expect(sent).toEqual([["forgejo", "abc123", "X-Subscription-Token"]]);
  });

  it("says why the runtime refused a token and keeps the chip as it was", async () => {
    const m = await mount(await withDestination());
    await type(m, "a b");
    await press(m, /Save token/u);
    expect(m.view.frame()).toContain("invalid network credential");
    expect(m.view.frame()).toContain("not set");
  });

  it("says so when no destination asks for a token, and when the runtime keeps none", async () => {
    const empty = await mount(inMemoryDestinations());
    expect(empty.view.frame()).toContain("No destination asks for a token");
    await unmount?.();
    const refused = await mount({
      list: () => Promise.resolve({ ok: true, destinations: [{ ...FORGEJO, revision: "r1" }] }),
      save: () => Promise.resolve({ ok: false, reason: "x" }),
      remove: () => Promise.resolve({ ok: false, reason: "x" }),
    });
    expect(refused.view.frame()).toContain("does not keep plugin tokens");
  });

  it("answers a pressed Refresh with a short notice, from the empty card and from the list", async () => {
    const empty = await mount(inMemoryDestinations());
    expect(empty.view.frame()).not.toContain("Up to date");
    await press(empty, /^Refresh$/u);
    expect(empty.view.frame()).toContain("Up to date");
    await unmount?.();
    const listed = await mount(await withDestination());
    expect(listed.view.frame()).not.toContain("Up to date");
    await press(listed, /^Refresh$/u);
    expect(listed.view.frame()).toContain("Up to date");
  });

  it("takes its mask, scheme and wording from the settings", async () => {
    const m = await mount(await withDestination(), {
      pluginCredentials: { maskGlyph: "*", defaultScheme: "Bearer", saveLabel: "Keep it" },
    });
    await type(m, "xyz");
    expect(m.view.frame()).toContain("***");
    expect(m.view.frame()).toContain("Sent as: Bearer");
    expect(m.view.frame()).toContain("Keep it");
  });
});
