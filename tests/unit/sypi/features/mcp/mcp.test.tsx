import { showFocus } from "../../../../helpers/sytui-version.ts";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpSettingsStore } from "../../../../../packages/runtime/src/mcp/settings.ts";
import { inMemoryMcp, type McpServerView } from "../../../../../apps/sypi/src/runtime/mcp.ts";
import { peerMcp } from "../../../../../apps/sypi/src/runtime/mcp-peer.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { MCP_OPEN, mcpFeature } from "../../../../../apps/sypi/src/features/mcp/index.tsx";
import {
  editMasked,
  joinArgs,
  splitArgs,
} from "../../../../../apps/sypi/src/features/mcp/model.ts";

let unmount: (() => Promise<void>) | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const DOCS: McpServerView = {
  id: "docs",
  name: "Docs",
  enabled: true,
  scope: "global",
  transport: { kind: "stdio", command: "/usr/bin/docs-server", argv: ["--fast", "my dir"] },
  hasSecret: false,
  envSet: [],
  status: "disconnected",
  tools: [],
};
const WEB: McpServerView = {
  id: "web",
  name: "Web",
  enabled: false,
  scope: "project",
  transport: { kind: "remote", url: "https://example.com/mcp" },
  hasSecret: true,
  envSet: [],
  status: "disconnected",
  tools: [],
};

async function mount(
  source = inMemoryMcp([DOCS, WEB], (server) =>
    Promise.resolve(
      server.id === "docs" ? { tools: ["search", "fetch_page"] } : { error: "connection refused" },
    ),
  ),
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(mcpFeature({ source }), ["palette"], {
    settings,
    columns: 110,
    rows: 50,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(MCP_OPEN);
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
const next = async (m: Mounted, times = 1) => {
  for (let i = 0; i < times; i += 1) await m.view.user.keyboard("{Tab}");
  await m.settle();
};

describe("MCP settings", () => {
  it("connects enabled servers on launch and publishes them for the minimal home notice", async () => {
    const m = await mount();
    expect(m.app.get().mcpConnected).toEqual(["Docs"]);
  });

  it("opens with the Add button focused, not Close: Enter starts the form and the id field takes the typing", async () => {
    const m = await mount();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    await type(m, "files");
    expect(m.view.frame()).toContain("Save");
    expect(m.view.frame()).toContain("files");
  });

  it("/mcp <server> opens that server's form; an unknown name is refused", async () => {
    const m = await mount();
    expect(m.view.frame()).not.toContain("Save");
    expect(await m.actions.run(MCP_OPEN, "nope")).toEqual({
      ok: false,
      reason: 'No MCP server "nope"',
    });
    expect(m.view.frame()).not.toContain("Save");
    expect(await m.actions.run(MCP_OPEN, "docs")).toEqual({ ok: true });
    await m.settle();
    expect(m.view.frame()).toContain("Save");
  });

  it("lists the configured servers with transport, scope and token state, never the token", async () => {
    const m = await mount();
    const frame = m.view.frame();
    expect(frame).toContain("Docs");
    expect(frame).toContain('/usr/bin/docs-server --fast "my dir"');
    expect(frame).toContain("https://example.com/mcp");
    expect(frame).toContain("token set");
    expect(frame).toContain("off");
    expect(frame).toContain("project");
  });

  it("shows each server's state, scope and token as their own chips, not one run of words", async () => {
    const m = await mount();
    const frame = m.view.frame();
    // On cells a chip is its words between its own rounded ends.
    for (const label of ["off", "global", "project", "token set"])
      expect(frame).toMatch(new RegExp(`[▐\\u{E0B6}] ?${label} ?[▌\\u{E0B4}]`, "u"));
  });

  it("a card shows its state and turns on or off; Show details opens its tools and edits, and closes again", async () => {
    const m = await mount(
      inMemoryMcp([{ ...DOCS, tools: ["search"] }], () => Promise.resolve({ tools: ["search"] })),
    );
    const button = (name: RegExp) => m.view.queryByRole("button", { name });
    expect(button(/^Disable$/u)).not.toBeNull();
    for (const hidden of [/^Edit$/u, /^Remove$/u, /Test connection/u])
      expect(button(hidden)).toBeNull();
    expect(m.view.frame()).not.toContain("search");
    await press(m, /^Show details$/u);
    for (const shown of [/^Edit$/u, /^Remove$/u, /Test connection/u])
      expect(button(shown)).not.toBeNull();
    expect(m.view.frame()).toContain("search");
    await press(m, /^Hide details$/u);
    expect(button(/^Edit$/u)).toBeNull();
    expect(button(/^Show details$/u)).not.toBeNull();
  });

  it("a test connection lists the server's tools, and a failed one says why", async () => {
    const m = await mount(
      inMemoryMcp([DOCS], () => Promise.resolve({ tools: ["search", "fetch_page"] })),
    );
    await press(m, /^Show details$/u);
    await press(m, /Test connection/u);
    expect(m.view.frame()).toContain("Tools (2)");
    expect(m.view.frame()).toContain("search, fetch_page");
    expect(m.view.frame()).toContain("connected");
    const failing = await mount(
      inMemoryMcp([DOCS], () => Promise.resolve({ error: "connection refused" })),
    );
    await press(failing, /^Show details$/u);
    await press(failing, /Test connection/u);
    expect(failing.view.frame()).toContain("connection refused");
    expect(failing.view.frame()).toContain("unavailable");
  });

  it("adds a server from the form; the source holds it", async () => {
    const m = await mount(inMemoryMcp());
    await press(m, /^Add server$/u);
    await type(m, "Notes");
    await next(m, 4);
    await type(m, "/opt/notes");
    await next(m);
    await type(m, '--root "a b"');
    await press(m, /^Save$/u);
    expect(await m.source.list()).toMatchObject({
      ok: true,
      servers: [
        {
          id: "notes",
          name: "Notes",
          scope: "global",
          transport: { kind: "stdio", command: "/opt/notes", argv: ["--root", "a b"] },
        },
      ],
    });
    expect(m.view.frame()).toContain('/opt/notes --root "a b"');
  });

  it("edits a server; the source holds the change", async () => {
    const m = await mount(inMemoryMcp([DOCS]));
    await press(m, /^Show details$/u);
    await press(m, /^Edit$/u);
    await showFocus(m.view.user);
    await next(m, 3);
    await type(m, "2");
    await press(m, /^Save$/u);
    expect(await m.source.list()).toMatchObject({
      servers: [{ id: "docs", transport: { command: "/usr/bin/docs-server2" } }],
    });
  });

  it("removes a server only after a yes", async () => {
    const m = await mount(inMemoryMcp([DOCS]));
    await press(m, /^Show details$/u);
    await press(m, /^Remove$/u);
    expect(m.view.frame()).toContain("Remove Docs for good?");
    expect(await m.source.list()).toMatchObject({ servers: [{ id: "docs" }] });
    await press(m, /Yes, remove/u);
    expect(await m.source.list()).toMatchObject({ servers: [] });
    expect(m.view.frame()).toContain("No MCP servers configured.");
  });

  it("enables and disables a server", async () => {
    const m = await mount();
    await press(m, /^Enable$/u);
    expect(await m.source.list()).toMatchObject({
      servers: [{ id: "docs" }, { id: "web", enabled: true }],
    });
  });

  it("masks a typed secret and sends it to the source on save", async () => {
    const m = await mount(inMemoryMcp([WEB]));
    await press(m, /^Show details$/u);
    await press(m, /^Edit$/u);
    // name, URL choice buttons, URL field, token field
    await showFocus(m.view.user);
    await next(m, 4);
    await type(m, "s3cret");
    expect(m.view.frame()).toContain("\u2022\u2022\u2022\u2022\u2022\u2022");
    expect(m.view.frame()).not.toContain("s3cret");
    await press(m, /^Save$/u);
    expect(m.source.secrets.get("web")).toBe("s3cret");
  });

  it("forgets a typed secret when the form is cancelled, so reopening never restores or sends it", async () => {
    const m = await mount(inMemoryMcp([{ ...WEB, hasSecret: false }]));
    await press(m, /^Show details$/u);
    await press(m, /^Edit$/u);
    await showFocus(m.view.user);
    await next(m, 4);
    await type(m, "s3cret");
    expect(m.view.frame()).toContain("\u2022\u2022\u2022\u2022\u2022\u2022");
    await press(m, /^Cancel$/u);
    await press(m, /^Edit$/u);
    expect(m.view.frame()).not.toContain("\u2022");
    await press(m, /^Save$/u);
    expect(m.source.secrets.has("web")).toBe(false);
  });

  it("follows its settings: labels, mask and where a new server is saved", async () => {
    const m = await mount(inMemoryMcp(), { mcp: { addLabel: "New", newScope: "project" } });
    expect(m.view.frame()).toContain("New");
    await press(m, /^New$/u);
    await type(m, "X");
    await next(m, 4);
    await type(m, "/bin/x");
    await press(m, /^Save$/u);
    expect(await m.source.list()).toMatchObject({ servers: [{ id: "x", scope: "project" }] });
    m.config.set(configWith({ mcp: { title: "Servers" } }));
    await m.settle();
    expect(m.view.frame()).toContain("Servers");
  });

  it("shows the runtime's reason when the servers cannot be read", async () => {
    const m = await mount({
      ...inMemoryMcp(),
      list: () => Promise.resolve({ ok: false, reason: "no profile is open" }),
    });
    expect(m.view.frame()).toContain("no profile is open");
  });
});

describe("MCP form text", () => {
  it("splits and joins arguments with quotes", () => {
    expect(splitArgs('--a "b c"  d')).toEqual(["--a", "b c", "d"]);
    expect(splitArgs(joinArgs(["x", "", "y z"]))).toEqual(["x", "", "y z"]);
  });

  it("edits a masked secret at its end", () => {
    expect(editMasked("abc", "\u2022\u2022\u2022d", "\u2022")).toBe("abcd");
    expect(editMasked("abc", "\u2022\u2022", "\u2022")).toBe("ab");
    expect(editMasked("", "pasted", "\u2022")).toBe("pasted");
  });
});

/** A peer backed by the runtime's own settings store, as the service answers it. */
function peer() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sypi-mcp-")));
  dirs.push(dir);
  const workspace = join(dir, "work");
  mkdirSync(workspace);
  const store = new McpSettingsStore({ rootDirectory: dir, workspaceDirectory: workspace });
  const target = (scope: "global" | "project" | "profile") => ({
    scope,
    workspaceIdentity: workspace,
    profileId: "p",
  });
  const tokens = new Map<string, string>();
  const fake = {
    getMcpSettings: () =>
      Promise.resolve(
        (() => {
          const snap = store.read();
          const servers = Object.fromEntries([
            ...Object.values(snap.global).map((d) => [d.id, { definition: d, source: "global" }]),
            ...Object.values(snap.projects[workspace] ?? {}).map((d) => [
              d.id,
              { definition: d, source: "project" },
            ]),
          ]);
          return { revision: snap.revision, servers };
        })(),
      ),
    setMcpSettings: (_p: string, scope: "global", rev: number, server: unknown) =>
      Promise.resolve(store.set(target(scope), rev, server)),
    clearMcpSettings: (_p: string, scope: "global", rev: number, id: string) =>
      Promise.resolve(store.clear(target(scope), rev, id)),
    listMcpConnections: () =>
      Promise.resolve([{ serverId: "docs", status: "connected", toolNames: ["search"], tools: 1 }]),
    connectMcpServer: () =>
      Promise.resolve([{ serverId: "docs", status: "connected", toolNames: ["search"] }]),
    getMcpCredentialStatus: (_p: string, id: string) => Promise.resolve(tokens.has(id)),
    getMcpOAuthStatus: () => Promise.resolve({ state: "none" as const }),
    setMcpBearerToken: (_p: string, id: string, token: string) => {
      tokens.set(id, token);
      return Promise.resolve();
    },
    clearMcpCredential: (_p: string, id: string) => {
      tokens.delete(id);
      return Promise.resolve();
    },
  };
  return { source: peerMcp(fake as never, () => "p"), dir, tokens };
}

describe("MCP settings over the runtime", () => {
  it("saves to the runtime's settings file, lists with connection tools, and removes", async () => {
    const { source, dir } = peer();
    expect(
      await source.save({
        id: "docs",
        name: "Docs",
        enabled: true,
        scope: "global",
        transport: { kind: "stdio", command: "/usr/bin/docs", argv: ["--x"] },
      }),
    ).toEqual({ ok: true });
    expect(await source.list()).toMatchObject({
      ok: true,
      servers: [{ id: "docs", scope: "global", status: "connected", tools: ["search"] }],
    });
    const file = JSON.parse(readFileSync(join(dir, "mcp", "settings.json"), "utf8")) as {
      global: Record<string, unknown>;
    };
    expect(Object.keys(file.global)).toEqual(["docs"]);

    expect(await source.setEnabled("docs", false)).toEqual({ ok: true });
    expect(await source.list()).toMatchObject({ servers: [{ enabled: false }] });
    expect(await source.remove("docs")).toEqual({ ok: true });
    expect(await source.list()).toMatchObject({ servers: [] });
  });

  it("explains a refusal of the runtime, and keeps a remote token out of the listing", async () => {
    const { source, tokens } = peer();
    expect(
      await source.save({
        id: "docs",
        name: "Docs",
        enabled: true,
        scope: "global",
        transport: { kind: "stdio", command: "relative/docs", argv: [] },
      }),
    ).toMatchObject({ ok: false, reason: "MCP command must be absolute" });
    await source.save({
      id: "web",
      name: "Web",
      enabled: true,
      scope: "global",
      transport: { kind: "remote", url: "https://example.com/mcp" },
      secret: "tok",
    });
    expect(tokens.get("web")).toBe("tok");
    const listing = await source.list();
    expect(JSON.stringify(listing)).not.toContain('tok"');
    expect(listing).toMatchObject({ servers: [{ id: "web", hasSecret: true }] });
  });
});
