import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryDestinations,
  type CredentialScheme,
  type DestinationsSource,
} from "../../../../../apps/sypi/src/runtime/destinations.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { mountFeature } from "../testing.tsx";
import {
  TRACKER_SETUP_OPEN,
  trackerSetupFeature,
} from "../../../../../apps/sypi/src/features/tracker-setup/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const PLAIN: ExtensionDetails = {
  id: "any-tracker",
  name: "Any tracker",
  version: "1.0.0",
  description: "A work tracker package",
  origin: "local:any-tracker",
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

async function installed(details: ExtensionDetails = { ...PLAIN, guidedSetup: "work-tracker" }) {
  const extensions = inMemoryExtensions({ "/p": details });
  const review = await extensions.review({ kind: "path", path: "/p" });
  if (review.ok) await extensions.install(review.review.token);
  return extensions;
}

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  extensions?: Awaited<ReturnType<typeof installed>>,
) {
  const base = inMemoryDestinations();
  const sent: [string, string, CredentialScheme][] = [];
  const destinations: DestinationsSource = {
    ...base,
    setCredential: (reference, value, scheme) => {
      sent.push([reference, value, scheme]);
      return base.setCredential?.(reference, value, scheme) ?? Promise.reject(new Error("none"));
    },
  };
  const editor = inMemoryProfileEditor({
    profiles: [{ id: "main", name: "Main", body: { packages: [] } }],
    active: "main",
  });
  const m = await mountFeature(
    trackerSetupFeature({ destinations, editor, extensions: extensions ?? (await installed()) }),
    ["palette"],
    { settings, columns: 110, rows: 50 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(TRACKER_SETUP_OPEN);
  await m.settle();
  return { ...m, destinations, editor, sent };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const type = async (m: Mounted, text: string) => {
  await m.view.user.keyboard(text);
  await m.settle();
};
async function fill(m: Mounted, values: readonly string[]) {
  for (const [at, value] of values.entries()) {
    if (at > 0) await type(m, "{Tab}");
    await type(m, value);
  }
}
const connect = async (m: Mounted, name = /Connect$/u) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
const listed = async (m: Mounted) => {
  const listing = await m.destinations.list();
  return listing.ok ? listing.destinations : [];
};

describe("guided work tracker setup", () => {
  it("creates a read destination, a POST and a PATCH folder, the settings and the key", async () => {
    const m = await mount();
    await fill(m, ["http://127.0.0.1:8080/", "acme", "plane_api_secret"]);
    await connect(m);
    const rows = await listed(m);
    expect(rows.map((row) => [row.id, row.method, row.url, row.urlPrefix])).toEqual([
      ["tracker-patch", "PATCH", "http://127.0.0.1:8080/api/v1/workspaces/acme/", true],
      ["tracker-post", "POST", "http://127.0.0.1:8080/api/v1/workspaces/acme/", true],
      ["tracker-read", "GET", "http://127.0.0.1:8080/api/v1/", true],
    ]);
    expect(rows.every((row) => row.credentialReference === "tracker")).toBe(true);
    const saved = m.editor.saved("main")?.packages[0];
    expect(saved).toMatchObject({ origin: "local:any-tracker", packageId: "any-tracker" });
    const settings = JSON.parse(saved?.value ?? "null") as {
      workspace: string;
      read: { destinationId: string; destinationRevision: string };
      writes: { destinationId: string; method: string }[];
    };
    expect(settings.workspace).toBe("acme");
    expect(settings.read.destinationRevision).toBe(
      rows.find((r) => r.id === "tracker-read")?.revision,
    );
    expect(settings.writes.map((w) => [w.destinationId, w.method])).toEqual([
      ["tracker-post", "POST"],
      ["tracker-patch", "PATCH"],
    ]);
    expect(m.sent).toEqual([["tracker", "plane_api_secret", "X-API-Key"]]);
    expect(m.view.frame()).toContain("Connected http://127.0.0.1:8080");
    expect(m.view.frame()).not.toContain("plane_api_secret");
  });

  it.each([
    ["https://10.example.com", false, false],
    ["https://192.168.example.com", false, false],
    ["https://localhost.example.com", false, false],
    ["http://127.example.com", false, false],
    ["https://172.16.0.1", true, false],
    ["http://127.0.0.1:8080", true, true],
  ])(
    "saves %s with private %s and loopback %s",
    async (url, allowPrivateAddresses, loopbackDevelopment) => {
      const m = await mount();
      await fill(m, [url, "acme", "key"]);
      await connect(m);
      const reach = { allowPrivateAddresses, loopbackDevelopment };
      expect(await listed(m)).toMatchObject([reach, reach, reach]);
    },
  );

  it.each([
    [
      "a bad address",
      ["https://user:pw@plane.example.invalid/", "acme", "key"],
      "must be an http(s) URL",
    ],
    ["a bad workspace", ["https://plane.example.invalid", "not a slug", "key"], "letters, digits"],
    ["a missing key", ["https://plane.example.invalid", "acme"], "Paste an API key"],
  ])("refuses %s, writing nothing", async (_name, values, said) => {
    const m = await mount();
    await fill(m, values);
    await connect(m);
    expect(m.view.frame()).toContain(said);
    expect(await listed(m)).toEqual([]);
    expect(m.editor.saved("main")?.packages).toEqual([]);
    expect(m.sent).toEqual([]);
  });

  it("refuses, writing nothing, when no installed package supports the setup", async () => {
    const m = await mount({}, await installed(PLAIN));
    await fill(m, ["https://plane.example.invalid", "acme", "key"]);
    await connect(m);
    expect(m.view.frame()).toContain("Install and turn on a work tracker package first");
    expect(await listed(m)).toEqual([]);
  });

  it("the reference, the prefix and the wording are settings", async () => {
    const m = await mount({
      trackerSetup: {
        credentialReference: "plane-key",
        destinationPrefix: "plane",
        connectLabel: "Link it",
      },
    });
    await fill(m, ["https://plane.example.invalid", "acme", "key"]);
    await connect(m, /Link it/u);
    expect((await listed(m)).map((row) => [row.id, row.credentialReference])).toEqual([
      ["plane-patch", "plane-key"],
      ["plane-post", "plane-key"],
      ["plane-read", "plane-key"],
    ]);
    expect(m.sent[0]?.[0]).toBe("plane-key");
  });

  it("waits for a slow runtime's extension list before Connect does anything", async () => {
    const real = await installed();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const m = await mount({}, { ...real, list: () => gate.then(() => real.list()) });
    expect(m.view.frame()).toContain("Waiting for the runtime to list its plugins");
    await fill(m, ["https://plane.example.invalid", "acme", "key"]);
    await connect(m);
    expect(await listed(m)).toEqual([]);
    release();
    await m.settle();
    expect(m.view.frame()).not.toContain("Waiting for the runtime");
    await connect(m);
    expect(await listed(m)).not.toEqual([]);
  });

  it("the loading wording is a setting", async () => {
    const real = await installed();
    const m = await mount(
      { trackerSetup: { loading: "Hold on" } },
      { ...real, list: () => new Promise(() => undefined) },
    );
    expect(m.view.frame()).toContain("Hold on");
  });
});
