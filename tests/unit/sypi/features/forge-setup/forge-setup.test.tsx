import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryDestinations } from "../../../../../apps/sypi/src/runtime/destinations.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { composerFeature } from "../../../../../apps/sypi/src/features/composer/index.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import {
  paletteFeature,
  PALETTE_OPEN,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { mountFeature } from "../testing.tsx";
import {
  FORGE_SETUP_API_OPEN,
  FORGE_SETUP_OPEN,
  forgeSetupFeature,
} from "../../../../../apps/sypi/src/features/forge-setup/index.tsx";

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
const GIT_API: ExtensionDetails = {
  ...PLAIN,
  id: "any-git-api",
  guidedSetup: "git-host-api",
};

async function installed(details: ExtensionDetails | undefined = GIT_HOST) {
  const extensions = inMemoryExtensions({ "/p": details });
  const review = await extensions.review({ kind: "path", path: "/p" });
  if (review.ok) await extensions.install(review.review.token);
  return extensions;
}

async function mount(
  settings: Record<string, Record<string, unknown>> = {},
  extensions?: Awaited<ReturnType<typeof installed>>,
  action: string = FORGE_SETUP_OPEN,
  rows = 80,
) {
  const destinations = inMemoryDestinations();
  const editor = inMemoryProfileEditor({
    profiles: [{ id: "main", name: "Main", body: { packages: [] } }],
    active: "main",
  });
  const m = await mountFeature(
    forgeSetupFeature({
      destinations,
      editor,
      extensions: extensions ?? (await installed()),
    }),
    ["palette"],
    {
      settings,
      columns: 110,
      rows,
    },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(action);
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
// The button, not the sheet title "Connect a Git API".
const BUTTON = /Connect(?! a)/u;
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
    expect(saved).toMatchObject({
      origin: "local:any-git-host",
      packageId: "any-git-host",
    });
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
    expect(await m.destinations.credentialStatus?.("forgejo")).toEqual({
      ok: true,
      stored: true,
    });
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
    const forge = forgeSetupFeature({
      destinations,
      editor,
      extensions: await installed(),
    });
    const together: Feature = {
      id: "forge-palette-composer",
      install: (context) => {
        const undo = [paletteFeature, composerFeature, forge].map((part) => part.install(context));
        return () => undo.forEach((step) => step());
      },
    };
    const m = await mountFeature(together, ["palette", "composer"], {
      columns: 110,
      rows: 80,
    });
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
    expect(rows.slice(server + 1, server + 4).join("\n")).toContain("git.example.invalid");
  });

  describe("API recipe", () => {
    const mountApi = async (settings: Record<string, Record<string, unknown>> = {}) =>
      mount(settings, await installed(GIT_API), FORGE_SETUP_API_OPEN);

    it("takes the typed address as the API root and also opens issues and reviews", async () => {
      const m = await mountApi();
      await fill(m, ["https://api.example.invalid/", "acme/app", "7", "s3cret"]);
      await connect(m);
      const rows = await listed(m);
      expect(rows.map((row) => row.id)).toEqual([
        "git-api-comment-7",
        "git-api-issue-create",
        "git-api-pr-create",
        "git-api-read",
        "git-api-review-7",
      ]);
      expect(rows.find((row) => row.id === "git-api-read")).toMatchObject({
        method: "GET",
        url: "https://api.example.invalid/",
        urlPrefix: true,
        credentialReference: "git-api",
      });
      expect(rows.find((row) => row.id === "git-api-review-7")).toMatchObject({
        method: "POST",
        url: "https://api.example.invalid/repos/acme/app/pulls/7/reviews",
      });
      const saved = m.editor.saved("main")?.packages[0];
      expect(saved).toMatchObject({ packageId: "any-git-api" });
      expect(JSON.parse(saved?.value ?? "null")).toMatchObject({
        baseUrl: "https://api.example.invalid",
      });
      expect(await m.destinations.credentialStatus?.("git-api")).toEqual({
        ok: true,
        stored: true,
      });
    });

    describe("directory write destination", () => {
      const DIRECTORY: ExtensionDetails = {
        ...GIT_API,
        guidedSetup: "git-host-api-directory",
      };
      const mountDirectory = async (settings: Record<string, Record<string, unknown>> = {}) =>
        mount(settings, await installed(DIRECTORY), FORGE_SETUP_API_OPEN);
      const form = ["https://api.example.invalid", "acme/app", "7", "tok"];

      it("is disclosed, created with a URL prefix and listed in the settings", async () => {
        const m = await mountDirectory();
        await fill(m, form);
        expect(m.view.frame().replace(/\s+/gu, "")).toContain(
          "anythingunderhttps://api.example.invalid/repos/acme/app/",
        );
        await connect(m);
        const repo = (await listed(m)).find((row) => row.id === "git-api-repo");
        expect(repo).toMatchObject({
          method: "POST",
          url: "https://api.example.invalid/repos/acme/app/",
          urlPrefix: true,
          credentialReference: "git-api",
        });
        const saved = JSON.parse(m.editor.saved("main")?.packages[0]?.value ?? "null") as {
          writes: { destinationId: string; urlPrefix?: boolean }[];
        };
        expect(saved.writes.find((w) => w.destinationId === "git-api-repo")?.urlPrefix).toBe(true);
      });

      it("keeps Connect reachable on a 24-row window: Tab scrolls it into view", async () => {
        const m = await mount({}, await installed(DIRECTORY), FORGE_SETUP_API_OPEN, 24);
        await fill(m, form);
        expect(m.view.frame()).not.toMatch(BUTTON);
        await next(m);
        await next(m);
        expect(m.view.frame()).toMatch(BUTTON);
        await connect(m);
        expect((await listed(m)).map((row) => row.id)).toContain("git-api-repo");
      });

      it("is skipped when the toggle is turned off", async () => {
        const m = await mountDirectory();
        await m.view.user.press(
          m.view.getByRole("button", { name: /Repository writes: allowed/u }),
        );
        await m.settle();
        await fill(m, form);
        await connect(m);
        expect((await listed(m)).map((row) => row.id)).not.toContain("git-api-repo");
      });

      it("starts off when the setting says so, and the wording is a setting", async () => {
        const m = await mountDirectory({
          forgeSetup: {
            directoryWrites: false,
            directoryOff: "Exact endpoints only",
          },
        });
        expect(m.view.frame()).toContain("Exact endpoints only");
        await fill(m, form);
        await connect(m);
        expect((await listed(m)).map((row) => row.id)).not.toContain("git-api-repo");
      });

      it("is never offered for a package that does not declare it", async () => {
        const m = await mountApi();
        expect(m.view.frame()).not.toContain("Repository writes");
        await fill(m, form);
        await connect(m);
        expect((await listed(m)).map((row) => row.id)).not.toContain("git-api-repo");
      });
    });

    it("configures only a package that declares the API recipe", async () => {
      const m = await mount({}, await installed(GIT_API), FORGE_SETUP_OPEN);
      await fill(m, ["https://git.example.invalid"]);
      await connect(m);
      expect(m.view.frame()).toContain("Install and turn on a Git host package first");
      expect(await listed(m)).toEqual([]);
    });

    it("the title, hint, reference and prefix are settings", async () => {
      const m = await mountApi({
        forgeSetup: {
          apiTitle: "Hook up the API",
          apiUrlPlaceholder: "Where is the API?",
          apiCredentialReference: "api-token",
          apiDestinationPrefix: "hub",
        },
      });
      expect(m.view.frame()).toContain("Hook up the API");
      expect(m.view.frame()).toContain("Where is the API?");
      await fill(m, ["https://api.example.invalid", "", "", "tok"]);
      await connect(m);
      expect((await listed(m)).map((row) => [row.id, row.credentialReference])).toEqual([
        ["hub-read", "api-token"],
      ]);
    });
  });

  it("Escape closes the form from the first field and from the masked token field", async () => {
    const first = await mount();
    expect(first.view.frame()).toContain("Connect a Git host");
    await type(first, "{Escape}");
    expect(first.view.frame()).not.toContain("Connect a Git host");
    await first.view.unmount();
    const second = await mount();
    unmount = () => second.view.unmount();
    await type(second, "{Tab}{Tab}{Tab}key{Escape}");
    expect(second.view.frame()).not.toContain("Connect a Git host");
  });

  it("waits for a slow runtime's extension list before Connect does anything", async () => {
    const real = await installed();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const m = await mount({}, { ...real, list: () => gate.then(() => real.list()) });
    expect(m.view.frame()).toContain("Waiting for the runtime to list its extensions");
    await fill(m, ["http://127.0.0.1:3100/"]);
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
      { forgeSetup: { loading: "Hold on" } },
      { ...real, list: () => new Promise(() => undefined) },
    );
    expect(m.view.frame()).toContain("Hold on");
  });
});
