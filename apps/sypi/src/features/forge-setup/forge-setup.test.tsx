import { afterEach, describe, expect, it } from "vitest";
import { inMemoryExtensions, type ExtensionDetails } from "../../runtime/extensions.ts";
import { inMemoryDestinations } from "../../runtime/destinations.ts";
import { inMemoryProfileEditor } from "../../runtime/profile-editor-memory.ts";
import { composerFeature } from "../composer/index.ts";
import type { Feature } from "../feature.ts";
import { paletteFeature, PALETTE_OPEN } from "../palette/index.tsx";
import { mountFeature } from "../testing.tsx";
import { FORGE_SETUP_OPEN, forgeSetupFeature } from "./index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const PLAIN: ExtensionDetails = {
  id: "any-git-host",
  name: "Any git host",
  version: "1.0.0",
  description: "A Git host package",
  origin: "local:any-git-host",
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

const GIT_HOST: ExtensionDetails = { ...PLAIN, guidedSetup: "git-host" };

async function installed(details: ExtensionDetails | undefined = GIT_HOST) {
  const extensions = inMemoryExtensions({ "/p": details });
  const review = await extensions.review({ kind: "path", path: "/p" });
  if (review.ok) await extensions.install(review.review.token);
  return extensions;
}

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  extensions?: Awaited<ReturnType<typeof installed>>,
) {
  const destinations = inMemoryDestinations();
  const editor = inMemoryProfileEditor({
    profiles: [{ id: "main", name: "Main", body: { packages: [] } }],
    active: "main",
  });
  const m = await mountFeature(
    forgeSetupFeature({ destinations, editor, extensions: extensions ?? (await installed()) }),
    ["palette"],
    {
      settings,
      columns: 110,
    },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(FORGE_SETUP_OPEN);
  await m.settle();
  return { ...m, destinations, editor };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const type = async (m: Mounted, text: string) => {
  await m.view.user.keyboard(text);
  await m.settle();
};
const next = async (m: Mounted) => {
  await m.view.user.keyboard("{Tab}");
  await m.settle();
};
const connect = async (m: Mounted) => {
  await m.view.user.press(m.view.getByRole("button", { name: /Connect$/u }));
  await m.settle();
};
async function fill(m: Mounted, values: readonly string[]) {
  for (const [at, value] of values.entries()) {
    if (at > 0) await next(m);
    await type(m, value);
  }
}
const listed = async (m: Mounted) => {
  const listing = await m.destinations.list();
  return listing.ok ? listing.destinations : [];
};

describe("guided Git host setup", () => {
  it("creates the destinations, the package settings and the token from one form", async () => {
    const m = await mount();
    await fill(m, ["http://127.0.0.1:3100/", "acme/app", "7, 9", "s3cret"]);
    await connect(m);
    const rows = await listed(m);
    expect(rows.map((row) => row.id)).toEqual([
      "forgejo-comment-7",
      "forgejo-comment-9",
      "forgejo-pr-create",
      "forgejo-read",
    ]);
    const read = rows.find((row) => row.id === "forgejo-read");
    expect(read).toMatchObject({
      method: "GET",
      url: "http://127.0.0.1:3100/api/v1/",
      urlPrefix: true,
      loopbackDevelopment: true,
      allowPrivateAddresses: true,
      returnCredentialedResponseBody: true,
      maxResponseBytes: 32768,
      credentialReference: "forgejo",
    });
    expect(rows.find((row) => row.id === "forgejo-comment-9")).toMatchObject({
      method: "POST",
      url: "http://127.0.0.1:3100/api/v1/repos/acme/app/issues/9/comments",
    });
    const saved = m.editor.saved("main")?.packages[0];
    expect(saved).toMatchObject({ origin: "local:any-git-host", packageId: "any-git-host" });
    const settings = JSON.parse(saved?.value ?? "null") as {
      read: { destinationRevision: string };
      writes: { destinationId: string; destinationRevision: string }[];
    };
    expect(settings.read.destinationRevision).toBe(read?.revision);
    expect(settings.writes.map((w) => w.destinationId)).toEqual([
      "forgejo-pr-create",
      "forgejo-comment-7",
      "forgejo-comment-9",
    ]);
    expect(await m.destinations.credentialStatus?.("forgejo")).toEqual({ ok: true, stored: true });
    expect(m.view.frame()).toContain("Connected http://127.0.0.1:3100");
    expect(m.view.frame()).not.toContain("s3cret");
  });

  it("refuses a bad address and writes nothing", async () => {
    const m = await mount();
    await fill(m, ["https://user:pw@git.example.invalid/"]);
    await connect(m);
    expect(m.view.frame()).toContain("must be an http(s) URL");
    expect(await listed(m)).toEqual([]);
    expect(m.editor.saved("main")?.packages).toEqual([]);
  });

  it("refuses, writing nothing, when no installed package supports the setup", async () => {
    const m = await mount({}, await installed(PLAIN));
    await fill(m, ["https://git.example.invalid"]);
    await connect(m);
    expect(m.view.frame()).toContain("Install and turn on a Git host package first");
    expect(await listed(m)).toEqual([]);
    expect(m.editor.saved("main")?.packages).toEqual([]);
  });

  it("the reference and the wording are settings", async () => {
    const m = await mount({
      forgeSetup: {
        credentialReference: "gitea-token",
        destinationPrefix: "gitea",
        connectLabel: "Link it",
      },
    });
    expect(m.view.frame()).toContain("Link it");
    await fill(m, ["https://git.example.invalid", "", "", "tok"]);
    await m.view.user.press(m.view.getByRole("button", { name: /Link it/u }));
    await m.settle();
    const rows = await listed(m);
    expect(rows.map((row) => [row.id, row.credentialReference])).toEqual([
      ["gitea-read", "gitea-token"],
    ]);
  });

  it("opened from the palette, the first field takes the typing even with a composer behind", async () => {
    const destinations = inMemoryDestinations();
    const editor = inMemoryProfileEditor({
      profiles: [{ id: "main", name: "Main", body: { packages: [] } }],
      active: "main",
    });
    const forge = forgeSetupFeature({ destinations, editor, extensions: await installed() });
    const together: Feature = {
      id: "forge-palette-composer",
      install: (context) => {
        const undo = [paletteFeature, composerFeature, forge].map((part) => part.install(context));
        return () => undo.forEach((step) => step());
      },
    };
    const m = await mountFeature(together, ["palette", "composer"], { columns: 110 });
    unmount = () => m.view.unmount();
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    await m.view.user.keyboard("Git host");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    await m.view.user.keyboard("git.example.invalid");
    await m.settle();
    // The address sits in the form's first field, not in the composer behind the sheet.
    const rows = m.view.frame().split("\n");
    const server = rows.findIndex((row) => row.includes("Server"));
    expect(rows[server + 1]).toContain("git.example.invalid");
  });
});
