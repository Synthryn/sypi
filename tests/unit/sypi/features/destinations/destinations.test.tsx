import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryDestinations,
  type DestinationsSource,
} from "../../../../../apps/sypi/src/runtime/destinations.ts";
import { mountFeature } from "../testing.tsx";
import {
  DESTINATIONS_OPEN,
  destinationsFeature,
} from "../../../../../apps/sypi/src/features/destinations/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(
  source: DestinationsSource = inMemoryDestinations(),
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(destinationsFeature({ source }), ["palette"], {
    settings,
    columns: 110,
    rows: 50,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(DESTINATIONS_OPEN);
  await m.settle();
  return { ...m, source };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
const type = async (m: Mounted, text: string) => {
  await m.view.user.keyboard(text);
  await m.settle();
};
const next = async (m: Mounted) => {
  await m.view.user.keyboard("{Tab}");
  await m.settle();
};
const first = async (m: Mounted) => {
  const listing = await m.source.list();
  return listing.ok ? listing.destinations[0] : undefined;
};

describe("network destinations", () => {
  it("opens with the Add button focused, not Close: Enter starts the form and the id field takes the typing", async () => {
    const m = await mount();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    await type(m, "alerts");
    expect(m.view.frame()).toContain("Save destination");
    expect(m.view.frame()).toContain("alerts");
  });

  it("creates, edits and deletes a destination, and an edit changes the revision", async () => {
    const m = await mount();
    expect(m.view.frame()).toContain("No destinations");
    expect(m.view.frame()).toContain("The web addresses plugins may contact");
    await press(m, /Add destination/u);
    await type(m, "alerts");
    await next(m);
    await type(m, "https://example.invalid/alerts");
    await next(m);
    await type(m, "host-reference");
    await press(m, /Save destination/u);
    const created = await first(m);
    expect(created).toMatchObject({
      id: "alerts",
      url: "https://example.invalid/alerts",
      method: "POST",
      credentialReference: "host-reference",
    });
    expect(m.view.frame()).toContain("https://example.invalid/alerts");
    expect(m.view.frame()).toContain("credential host-reference");
    expect(m.view.frame()).toContain("Plugins send new data here");
    expect(m.view.frame()).not.toContain("No destinations");

    await press(m, /Edit alerts/u);
    await type(m, "{Backspace}".repeat("https://example.invalid/alerts".length));
    await type(m, "https://example.invalid/updated");
    await press(m, /Method: POST/u);
    await press(m, /Save destination/u);
    const edited = await first(m);
    expect(edited).toMatchObject({ url: "https://example.invalid/updated", method: "GET" });
    expect(edited?.revision).not.toBe(created?.revision);
    expect(m.view.frame()).not.toContain("revision ");
    expect(m.view.frame()).toContain("Plugins read from here");
    expect(m.view.frame()).not.toContain("Plugins send new data here");

    await press(m, /Edit alerts/u);
    expect(m.view.frame()).toContain("Method: GET");
    await press(m, /Delete destination/u);
    expect(await first(m)).toBeUndefined();
    expect(m.view.frame()).toContain("No destinations");
  });

  it("Enter in a field saves the destination, as the Save button does", async () => {
    const m = await mount();
    await press(m, /Add destination/u);
    await type(m, "pinged");
    await next(m);
    await type(m, "https://example.invalid/ping");
    await type(m, "{Enter}");
    expect(await first(m)).toMatchObject({ id: "pinged", url: "https://example.invalid/ping" });
  });

  it("keeps the form and shows the runtime's refusal for an invalid destination", async () => {
    const m = await mount();
    await press(m, /Add destination/u);
    await type(m, "bad");
    await next(m);
    await type(m, "https://user:secret@example.invalid/");
    await press(m, /Save destination/u);
    expect(m.view.frame()).toContain("invalid destination");
    expect(m.view.frame()).toContain("Save destination");
    expect(await first(m)).toBeUndefined();
    await press(m, /Cancel/u);
    expect(m.view.frame()).not.toContain("Save destination");
  });

  it("the method button reaches PATCH after POST and GET", async () => {
    const m = await mount(inMemoryDestinations());
    await press(m, /Add destination/u);
    await type(m, "edits");
    await next(m);
    await type(m, "https://example.invalid/api/");
    await press(m, /Method: POST/u);
    await press(m, /Method: GET/u);
    expect(m.view.frame()).toContain("Method: PATCH");
    await press(m, /Save destination/u);
    expect(await first(m)).toMatchObject({ id: "edits", method: "PATCH" });
  });

  it("every label, the starting method and the revision line are settings", async () => {
    const m = await mount(inMemoryDestinations(), {
      destinations: {
        addLabel: "New endpoint",
        defaultMethod: "GET",
        showRevision: false,
        title: "Endpoints",
        revisionLine: "rev {revision}",
      },
    });
    expect(m.view.frame()).toContain("Endpoints");
    await press(m, /New endpoint/u);
    expect(m.view.frame()).toContain("Method: GET");
    await type(m, "feed");
    await next(m);
    await type(m, "https://example.invalid/feed/");
    await press(m, /Save destination/u);
    expect(await first(m)).toMatchObject({ method: "GET" });
    expect(m.view.frame()).not.toContain("rev ");
    m.config.set((c) => ({ ...c, destinations: { ...c.destinations, showRevision: true } }));
    await m.settle();
    expect(m.view.frame()).toContain("rev rev-1");
  });

  it("sets the response caps and the credentialed body switch, and refuses a non-number", async () => {
    const m = await mount();
    await press(m, /Add destination/u);
    await type(m, "forge");
    await next(m);
    await type(m, "https://git.example.invalid/api/v1/");
    await next(m);
    await type(m, "forgejo");
    await next(m);
    await type(m, "32x");
    await press(m, /Save destination/u);
    expect(m.view.frame()).toContain("maxResponseBytes must be a whole number");
    expect(await first(m)).toBeUndefined();
    await press(m, /Cancel/u);
    await press(m, /Add destination/u);
    await type(m, "forge");
    await next(m);
    await type(m, "https://git.example.invalid/api/v1/");
    await next(m);
    await next(m);
    await type(m, "32768");
    await next(m);
    await type(m, "2048");
    expect(m.view.frame()).not.toContain("can read what the server returns");
    await press(m, /Return credentialed response: off/u);
    expect(m.view.frame()).toContain("can read what the server returns");
    await press(m, /Save destination/u);
    expect(await first(m)).toMatchObject({
      maxResponseBytes: 32768,
      maxFileBytes: 2048,
      returnCredentialedResponseBody: true,
    });
    await press(m, /Edit forge/u);
    expect(m.view.frame()).toContain("Return credentialed response: on");
  });

  it("says why the list cannot be read", async () => {
    const m = await mount({
      list: () => Promise.resolve({ ok: false, reason: "the runtime is not reachable" }),
      save: () => Promise.resolve({ ok: false, reason: "x" }),
      remove: () => Promise.resolve({ ok: false, reason: "x" }),
    });
    expect(m.view.frame()).toContain("the runtime is not reachable");
  });
});
