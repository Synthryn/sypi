import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryMcp,
  unavailableMcp,
  type McpServerView,
} from "../../../../../apps/sypi/src/runtime/mcp.ts";
import { peerMcp } from "../../../../../apps/sypi/src/runtime/mcp-peer.ts";
import { attachPoint, liveSource, mountFeature } from "../testing.tsx";
import { MCP_OPEN, mcpFeature } from "../../../../../apps/sypi/src/features/mcp/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const KEYED: McpServerView = {
  id: "keyed",
  name: "Keyed",
  enabled: true,
  scope: "global",
  transport: { kind: "stdio", command: "/opt/keyed", argv: [], env: ["API_KEY"] },
  hasSecret: false,
  envSet: ["API_KEY"],
  status: "disconnected",
  tools: [],
};

async function mount(
  source = inMemoryMcp(),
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

/** MCP opened on `initial`, behind an attach hook the test fires. */
async function openAttached(initial: ReturnType<typeof unavailableMcp>) {
  const live = liveSource(initial);
  const attach = attachPoint();
  const m = await mountFeature(
    mcpFeature({ source: live.source, onAttach: attach.onAttach }),
    ["palette"],
    { columns: 110, rows: 50 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(MCP_OPEN);
  await m.settle();
  return { live, m, attach };
}

describe("mcp before the runtime attaches", () => {
  it("a list the starting runtime refused is read again once the runtime attaches", async () => {
    const { live, m, attach } = await openAttached(unavailableMcp());
    expect(m.view.frame()).not.toContain("Keyed");
    live.attach(inMemoryMcp([KEYED]));
    attach.fire();
    await m.settle();
    expect(m.view.frame()).toContain("Keyed");
  });

  it("a list already shown is not read again when a runtime attaches", async () => {
    const { live, m, attach } = await openAttached(inMemoryMcp([KEYED]));
    const before = live.reads();
    attach.fire();
    await m.settle();
    expect(live.reads()).toBe(before);
  });

  it("stops following attaches once uninstalled", async () => {
    const { live, m, attach } = await openAttached(unavailableMcp());
    const before = live.reads();
    m.uninstall();
    attach.fire();
    await m.settle();
    expect(live.reads()).toBe(before);
  });
});

describe("MCP environment variables", () => {
  it("adds a variable with a masked value and hands name and value to the source on save", async () => {
    const m = await mount();
    await press(m, /^Add server$/u);
    await type(m, "Notes");
    await next(m, 4);
    await type(m, "/opt/notes");
    await next(m, 2);
    await type(m, "API_KEY");
    await next(m);
    await type(m, "s3cret");
    expect(m.view.frame()).toContain("\u2022\u2022\u2022\u2022\u2022\u2022");
    expect(m.view.frame()).not.toContain("s3cret");
    await press(m, /^Add variable$/u);
    expect(m.view.frame()).toContain("API_KEY");
    expect(m.view.frame()).not.toContain("s3cret");
    await press(m, /^Save$/u);
    expect(m.source.envValues.get("notes:API_KEY")).toBe("s3cret");
    expect(await m.source.list()).toMatchObject({
      servers: [{ id: "notes", transport: { env: ["API_KEY"] }, envSet: ["API_KEY"] }],
    });
    expect(m.view.frame()).toContain("1 env");
  });

  it("editing shows a stored value as kept, never its text, and removing the variable drops it", async () => {
    const m = await mount(inMemoryMcp([KEYED]));
    await press(m, /^Show details$/u);
    await press(m, /^Edit$/u);
    expect(m.view.frame()).toContain("value stored");
    await press(m, /^Remove variable$/u);
    await press(m, /^Save$/u);
    expect(await m.source.list()).toMatchObject({
      servers: [{ id: "keyed", transport: { env: [] }, envSet: [] }],
    });
  });

  it("rejects a variable name that is not an identifier", async () => {
    const m = await mount(inMemoryMcp([KEYED]), { mcp: { envAddLabel: "Put" } });
    await press(m, /^Show details$/u);
    await press(m, /^Edit$/u);
    await next(m, 7);
    await type(m, "bad name");
    await press(m, /^Put$/u);
    expect(m.view.frame()).toContain("letters, digits and _");
  });
});

describe("MCP environment over the runtime peer", () => {
  it("declares names in the settings, sends values separately and clears the ones dropped", async () => {
    const values = new Map<string, string>();
    let settings: Record<string, unknown> = {};
    const peer = {
      getMcpSettings: () =>
        Promise.resolve({
          revision: 1,
          servers: Object.fromEntries(
            Object.entries(settings).map(([id, definition]) => [
              id,
              { definition, source: "global" },
            ]),
          ),
        }),
      setMcpSettings: (_p: string, _s: string, _r: number, server: { id: string }) => {
        settings[server.id] = server;
        return Promise.resolve({ status: "updated", revision: 2 });
      },
      listMcpConnections: () => Promise.resolve([]),
      setMcpEnvValue: (_p: string, id: string, name: string, value: string) => {
        values.set(`${id}:${name}`, value);
        return Promise.resolve();
      },
      clearMcpEnvValue: (_p: string, id: string, name: string) => {
        values.delete(`${id}:${name}`);
        return Promise.resolve();
      },
      getMcpEnvStatus: (_p: string, id: string, name: string) =>
        Promise.resolve(values.has(`${id}:${name}`)),
      getMcpCredentialStatus: () => Promise.resolve(false),
      getMcpOAuthStatus: () => Promise.resolve({ state: "none" as const }),
    };
    const source = peerMcp(peer as never, () => "p");
    const draft = {
      id: "keyed",
      name: "Keyed",
      enabled: true,
      scope: "global" as const,
      transport: { kind: "stdio" as const, command: "/opt/keyed", argv: [], env: ["A", "B"] },
      envValues: { A: "one", B: "two" },
    };
    expect(await source.save(draft)).toEqual({ ok: true });
    expect(JSON.stringify(settings)).not.toContain("one");
    expect(await source.list()).toMatchObject({
      servers: [{ transport: { env: ["A", "B"] }, envSet: ["A", "B"] }],
    });
    await source.save({ ...draft, transport: { ...draft.transport, env: ["A"] }, envValues: {} });
    expect([...values.keys()]).toEqual(["keyed:A"]);
    expect(JSON.stringify(await source.list())).not.toContain("one");
  });
});
