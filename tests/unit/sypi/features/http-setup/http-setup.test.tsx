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
  HTTP_SETUP_OPEN,
  httpSetupFeature,
} from "../../../../../apps/sypi/src/features/http-setup/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const PLAIN: ExtensionDetails = {
  id: "any-client",
  name: "Any client",
  version: "1.0.0",
  description: "An HTTP client package",
  origin: "local:any-client",
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

async function installed(details: ExtensionDetails = { ...PLAIN, guidedSetup: "http-api" }) {
  const extensions = inMemoryExtensions({ "/p": details });
  const review = await extensions.review({ kind: "path", path: "/p" });
  if (review.ok) await extensions.install(review.review.token);
  return extensions;
}

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  extensions?: Awaited<ReturnType<typeof installed>>,
  packages: { origin: string; packageId: string; value: string }[] = [],
  size: { columns: number; rows: number } = { columns: 110, rows: 50 },
  hint?: string,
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
    profiles: [{ id: "main", name: "Main", body: { packages } }],
    active: "main",
  });
  const m = await mountFeature(
    httpSetupFeature({ destinations, editor, extensions: extensions ?? (await installed()) }),
    ["palette"],
    { settings, ...size },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(HTTP_SETUP_OPEN, hint);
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
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};
const listed = async (m: Mounted) => {
  const listing = await m.destinations.list();
  return listing.ok ? listing.destinations : [];
};
interface Saved {
  destinations: {
    destinationId: string;
    destinationRevision: string;
    method: string;
    url: string;
  }[];
  [key: string]: unknown;
}
const saved = (m: Mounted): Saved =>
  JSON.parse(m.editor.saved("main")?.packages[0]?.value ?? "null") as Saved;

// A row's text without the half-block edges the cell route draws around the card and each button.
const label = (row: string): string => row.replace(/[▐▌▄▀]/gu, "").trim();

describe("guided HTTP API setup", () => {
  it("creates a destination per method at the folder, lists them in the settings and stores the token", async () => {
    const m = await mount();
    await fill(m, ["https://api.example.invalid/v1", "shop", "s3cret"]);
    await press(m, /Connect$/u);
    const rows = await listed(m);
    expect(
      rows
        .map((row) => [row.id, row.method, row.url, row.urlPrefix])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual(
      ["DELETE", "GET", "PATCH", "POST", "PUT"].map((method) => [
        `http-shop-${method.toLowerCase()}`,
        method,
        "https://api.example.invalid/v1/",
        true,
      ]),
    );
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.credentialReference === "http-shop")).toBe(true);
    expect(m.editor.saved("main")?.packages[0]).toMatchObject({
      origin: "local:any-client",
      packageId: "any-client",
    });
    expect(
      saved(m).destinations.map((d) => [d.destinationId, d.method, d.destinationRevision]),
    ).toEqual(
      ["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => [
        `http-shop-${method.toLowerCase()}`,
        method,
        rows.find((r) => r.method === method)?.revision,
      ]),
    );
    expect(m.sent).toEqual([["http-shop", "s3cret", "Bearer"]]);
    expect(m.view.frame()).toContain(
      "Connected https://api.example.invalid/v1/: 5 destinations and a token",
    );
    expect(m.view.frame()).not.toContain("s3cret");
  });

  it("derives the name from the address, and without a token makes open destinations and stores nothing", async () => {
    const m = await mount();
    await fill(m, ["http://127.0.0.1:8080"]);
    await press(m, /Connect$/u);
    const rows = await listed(m);
    expect(rows.map((row) => row.id).toSorted()[0]).toBe("http-127-0-0-1-delete");
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.credentialReference === null && row.loopbackDevelopment)).toBe(
      true,
    );
    expect(m.sent).toEqual([]);
    expect(m.view.frame()).toContain("5 destinations, settings saved");
  });

  it("opens with the address and name a plugin's Connect button passed, and connects to them as given", async () => {
    const m = await mount({}, undefined, [], undefined, "https://slack.com/api slack");
    expect(m.view.frame()).toContain("https://slack.com/api");
    await press(m, /Connect$/u);
    const rows = await listed(m);
    expect(rows.map((row) => row.id)).toContain("http-slack-get");
    expect(rows).toHaveLength(5);
    expect(rows.every((row) => row.url === "https://slack.com/api/")).toBe(true);
  });

  it("adds a second API beside the first, replaces a repeated one and keeps the package's other settings", async () => {
    const earlier = ["get", "post", "put", "patch", "delete"].map((method) => ({
      destinationId: `http-one-${method}`,
      destinationRevision: "r",
      method: method.toUpperCase(),
      url: "https://one.example.invalid/",
    }));
    const m = await mount({}, undefined, [
      {
        origin: "local:any-client",
        packageId: "any-client",
        value: JSON.stringify({ bodyChars: 900, destinations: earlier }),
      },
    ]);
    await fill(m, ["https://two.example.invalid/", "two", "k2"]);
    await press(m, /Connect$/u);
    await press(m, /Connect$/u);
    expect(saved(m).destinations.map((d) => d.destinationId)).toEqual([
      ...["get", "post", "put", "patch", "delete"].map((method) => `http-one-${method}`),
      ...["get", "post", "put", "patch", "delete"].map((method) => `http-two-${method}`),
    ]);
    expect(saved(m)["bodyChars"]).toBe(900);
    expect(saved(m).destinations[0]?.destinationRevision).toBe("r");
    expect(await listed(m)).toHaveLength(5);
  });

  it("refuses an unusable address or name, writing nothing", async () => {
    for (const [values, said] of [
      [["https://user:pw@api.example.invalid/"], "must be an http(s) URL"],
      [["https://api.example.invalid/?q=1"], "must be an http(s) URL"],
      [["https://api.example.invalid/", "not a name"], "letters, digits"],
    ] as const) {
      const m = await mount();
      await fill(m, values);
      await press(m, /Connect$/u);
      expect(m.view.frame()).toContain(said);
      expect(await listed(m)).toEqual([]);
      expect(m.editor.saved("main")?.packages).toEqual([]);
      expect(m.sent).toEqual([]);
      await unmount?.();
    }
  });

  it("refuses, writing nothing, when no installed package supports the setup", async () => {
    const m = await mount({}, await installed(PLAIN));
    await fill(m, ["https://api.example.invalid/", "x", "key"]);
    await press(m, /Connect$/u);
    expect(m.view.frame()).toContain("Install and turn on an HTTP client package first");
    expect(await listed(m)).toEqual([]);
  });

  it("plain sends the bare token: it is a default and one press before X-API-Key", async () => {
    const m = await mount({ httpSetup: { defaultScheme: "plain" } });
    expect(m.view.frame()).toContain("Token sent as: plain");
    await fill(m, ["https://api.example.invalid/", "x", "key"]);
    await press(m, /Token sent as/u);
    expect(m.view.frame()).toContain("Token sent as: X-API-Key");
    // X-Subscription-Token, basic, token, Bearer, Bot, Token token=, then plain again.
    await press(m, /Token sent as/u);
    expect(m.view.frame()).toContain("Token sent as: X-Subscription-Token");
    for (let step = 0; step < 6; step++) await press(m, /Token sent as/u);
    await press(m, /Connect$/u);
    expect(m.sent).toEqual([["http-x", "key", "plain"]]);
  });

  it("the scheme button, the default scheme, the prefix and the wording are settings", async () => {
    const m = await mount({
      httpSetup: { defaultScheme: "X-API-Key", destinationPrefix: "api", connectLabel: "Link it" },
    });
    expect(m.view.frame()).toContain("Token sent as: X-API-Key");
    await fill(m, ["https://api.example.invalid/", "x", "key"]);
    await press(m, /Token sent as/u);
    expect(m.view.frame()).toContain("Token sent as: X-Subscription-Token");
    await press(m, /Token sent as/u);
    expect(m.view.frame()).toContain("Token sent as: basic");
    await press(m, /Token sent as/u);
    expect(m.view.frame()).toContain("Token sent as: token");
    await press(m, /Link it/u);
    expect((await listed(m)).map((row) => row.id).toSorted()[0]).toBe("api-x-delete");
    expect(m.sent).toEqual([["api-x", "key", "token"]]);
  });

  it("basic asks for the email or user name beside the token and stores them as one secret", async () => {
    const m = await mount({ httpSetup: { defaultScheme: "basic" } });
    expect(m.view.frame()).toContain("Email or user name");
    await fill(m, ["https://jira.example.invalid/rest/api/3", "jira", "me@example.com", "api-tok"]);
    await press(m, /Connect$/u);
    expect(m.sent).toEqual([["http-jira", "me@example.com:api-tok", "basic"]]);
    expect(m.view.frame()).not.toContain("api-tok");
  });

  it("basic without a user name refuses, writing nothing", async () => {
    const m = await mount({ httpSetup: { defaultScheme: "basic" } });
    await fill(m, ["https://jira.example.invalid/", "jira", "", "api-tok"]);
    await press(m, /Connect$/u);
    expect(m.view.frame()).toContain("Basic needs the email or user name");
    expect(await listed(m)).toEqual([]);
    expect(m.sent).toEqual([]);
  });

  it("with two packages offering the setup, writes nothing until one is chosen, then only to it", async () => {
    const second: ExtensionDetails = {
      ...PLAIN,
      id: "other-client",
      name: "Other client",
      origin: "local:other-client",
      guidedSetup: "http-api",
    };
    const extensions = inMemoryExtensions({
      "/a": { ...PLAIN, guidedSetup: "http-api" },
      "/b": second,
    });
    for (const path of ["/a", "/b"]) {
      const review = await extensions.review({ kind: "path", path });
      if (review.ok) await extensions.install(review.review.token);
    }
    const m = await mount({}, extensions);
    await fill(m, ["https://api.example.invalid/", "x", "key"]);
    await press(m, /Connect$/u);
    expect(m.view.frame()).toContain("Choose which package these destinations are for");
    expect(await listed(m)).toEqual([]);
    expect(m.sent).toEqual([]);
    await press(m, /For: choose a package/u);
    expect(m.view.frame()).toContain("For: Any client");
    await press(m, /For: Any client/u);
    expect(m.view.frame()).toContain("For: Other client");
    await press(m, /Connect$/u);
    expect(m.editor.saved("main")?.packages.map((p) => p.packageId)).toEqual(["other-client"]);
  });

  it("waits for a slow runtime's extension list instead of claiming there is none", async () => {
    const real = await installed();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const m = await mount({}, { ...real, list: () => gate.then(() => real.list()) });
    expect(m.view.frame()).toContain("Waiting for the runtime to list its plugins");
    expect(m.view.frame()).not.toContain("does not expose");
    // Connect does nothing while the list is pending.
    await fill(m, ["https://api.example.invalid/v1", "x", "key"]);
    await press(m, /Connect$/u);
    expect(await listed(m)).toEqual([]);
    release();
    await m.settle();
    expect(m.view.frame()).not.toContain("Waiting for the runtime");
    await press(m, /Connect$/u);
    expect(await listed(m)).not.toEqual([]);
  });

  it("Escape closes the form while its first field has the focus", async () => {
    const m = await mount();
    expect(m.view.frame()).toContain("Connect an HTTP API");
    await type(m, "{Escape}");
    expect(m.view.frame()).not.toContain("Connect an HTTP API");
  });

  it("Escape closes the form from the masked token field as well", async () => {
    const m = await mount();
    expect(m.view.frame()).toContain("Connect an HTTP API");
    await type(m, "{Tab}{Tab}key{Escape}");
    expect(m.view.frame()).not.toContain("Connect an HTTP API");
  });

  it("stacks the scheme and Connect buttons as full-width taps on a phone", async () => {
    const m = await mount({}, undefined, [], { columns: 45, rows: 60 });
    const frame = m.view.frame().split("\n");
    const start = (text: string) =>
      frame.find((row) => label(row).startsWith(text) && label(row).length < 30)?.indexOf(text) ??
      -1;
    // A centred label of a button that fills the card starts well inside it; a shrunk button's starts at its edge.
    expect(start("Token sent as")).toBeGreaterThan(6);
    expect(start("Connect")).toBeGreaterThan(14);
  });
});
