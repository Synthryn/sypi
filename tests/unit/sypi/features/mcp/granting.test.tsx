import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpProjectCandidate } from "../../../../../packages/runtime/src/mcp/project-file.ts";
import { inMemoryMcp, type McpServerView } from "../../../../../apps/sypi/src/runtime/mcp.ts";
import { MCP_OPEN, mcpFeature } from "../../../../../apps/sypi/src/features/mcp/index.tsx";
import { GUARDED, pause, SMALL, tabTo, unseenWhenGranted, words } from "../../ui/reading.ts";
import { mountFeature } from "../testing.tsx";
import { inMemoryMcpContext } from "./harness.ts";

let unmount: (() => Promise<void>) | undefined;
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.useRealTimers();
});

const all = words(120);

const candidate = (over: Partial<McpProjectCandidate> = {}): McpProjectCandidate => ({
  id: "tool",
  name: "Tool",
  state: "pending",
  kind: "stdio",
  command: "tool",
  resolvedCommand: "/usr/bin/tool",
  argv: ["--serve"],
  droppedEnvValues: [],
  droppedHeaders: [],
  digest: "d1".repeat(32),
  ...over,
});

const server = (over: Partial<McpServerView> = {}): McpServerView => ({
  id: "notes",
  name: "Notes",
  enabled: false,
  scope: "global",
  transport: { kind: "stdio", command: "/opt/notes", argv: ["--fast"], env: ["TOKEN"] },
  hasSecret: false,
  envSet: ["TOKEN"],
  status: "disconnected",
  tools: [],
  ...over,
});

async function mount(
  source: ReturnType<typeof inMemoryMcp>,
  [columns, rows]: readonly [number, number],
  context?: ReturnType<typeof inMemoryMcpContext>,
) {
  const m = await mountFeature(
    mcpFeature({ source, ...(context === undefined ? {} : { context }) }),
    ["palette"],
    { settings: GUARDED, columns, rows },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(MCP_OPEN);
  await m.settle();
  await pause();
  return m;
}
type Mounted = Awaited<ReturnType<typeof mount>>;
/** Walks to the granting button and presses it until `granted`; the words never on screen by then. */
const unseen = async (
  m: Mounted,
  name: RegExp,
  texts: readonly string[],
  granted: () => boolean,
) => {
  const first = m.view.frame();
  await tabTo(m, name);
  const missed = await unseenWhenGranted(m, texts, granted);
  return missed.filter((word) => !first.includes(word));
};
const press = async (m: Mounted, name: RegExp): Promise<void> => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await pause();
};

const approved = (source: ReturnType<typeof inMemoryMcp>) => (): boolean =>
  source.projectCandidates[0]?.state === "approved";

/** Whether the server was turned on; counts what the card asks for, not what the list then says. */
const enabled = (source: ReturnType<typeof inMemoryMcp>) => {
  const setEnabled = vi.spyOn(source, "setEnabled");
  return () => setEnabled.mock.calls.some(([, on]) => on);
};

const reading = (name: string) =>
  inMemoryMcpContext({
    owner: "profile-a",
    items: [
      {
        serverId: "notes",
        item: { reference: "r", family: "resource", name },
        content: "text",
      },
    ],
  });

/** Tabs to the button `label`, in sight or not: a compact one is four cells wider than its words. */
const focusOn = async (m: Mounted, label: string): Promise<void> => {
  for (let tabs = 0; m.focused()?.width !== label.length + 4; tabs++) {
    if (tabs > 60) throw new Error(`no focus on ${label}`);
    await m.view.user.keyboard("{Tab}");
  }
};

describe("approving a server of the project file", () => {
  it.each(SMALL)("waits until its whole command was shown, at %i x %i", async (columns, rows) => {
    const source = inMemoryMcp([], undefined, undefined, [candidate({ argv: all })]);
    const m = await mount(source, [columns, rows]);
    expect(await unseen(m, /Show rest|Approve/u, all, approved(source))).toEqual([]);
  });

  it("takes one press where all of it fits", async () => {
    const source = inMemoryMcp([], undefined, undefined, [candidate()]);
    const m = await mount(source, [100, 30]);
    // The list starts under the page's empty state: walking to the button brings all of the entry up.
    await tabTo(m, /Show rest|Approve/u);
    await pause();
    await m.view.user.keyboard("{Enter}");
    await pause();
    expect(approved(source)()).toBe(true);
  });

  it("tells arguments apart and writes out what cannot be seen", async () => {
    const argv = ["a b", "", "x\u202Ey"];
    const m = await mount(inMemoryMcp([], undefined, undefined, [candidate({ argv })]), [100, 30]);
    const frame = m.view.frame();
    expect(frame).toContain("tool 'a b' ''");
    expect(frame).toContain("\u27E8U+202E\u27E9");
  });
});

describe("turning a server on", () => {
  it.each(SMALL)("waits until its whole command was shown, at %i x %i", async (columns, rows) => {
    const names = words(100).map((word) => word.toUpperCase());
    const env = names.slice(80);
    const source = inMemoryMcp([
      server({
        transport: { kind: "stdio", command: "/opt/notes", argv: names.slice(0, 80), env },
      }),
    ]);
    const on = enabled(source);
    const m = await mount(source, [columns, rows]);
    expect(await unseen(m, /Show rest|^Enable$/u, names, on)).toEqual([]);
  });

  it("takes one press where all of it fits, and none is needed to read it", async () => {
    const source = inMemoryMcp([server()]);
    const on = enabled(source);
    const m = await mount(source, [100, 30]);
    expect(m.view.frame()).toContain("/opt/notes --fast");
    expect(m.view.frame()).toContain("Environment: TOKEN (value stored)");
    await press(m, /^Enable$/u);
    expect(on()).toBe(true);
  });

  it("is not asked for to turn one off, however long its command is", async () => {
    const source = inMemoryMcp([
      server({ enabled: true, transport: { kind: "stdio", command: "/opt/notes", argv: all } }),
    ]);
    const m = await mount(source, [80, 24]);
    await press(m, /^Disable$/u);
    const listed = await source.list();
    expect(listed.ok && listed.servers[0]?.enabled).toBe(false);
  });
});

describe("allowing a read from a server", () => {
  const ask = async (name: string, size: readonly [number, number]) => {
    const context = reading(name);
    const m = await mount(inMemoryMcp([server({ enabled: true })]), size, context);
    const enter = async (): Promise<void> => {
      await m.view.user.keyboard("{Enter}");
      await pause();
    };
    for (const label of [/^Show details$/u, /^Browse contexts$/u, /^Load contexts$/u]) {
      await tabTo(m, label);
      await enter();
    }
    await focusOn(m, "Read selected resource");
    await enter();
    return { m, context };
  };

  it.each(SMALL)("waits until all it names was shown, at %i x %i", async (columns, rows) => {
    const { m, context } = await ask(all.join(" "), [columns, rows]);
    // The granting button comes after the refusal.
    await focusOn(m, "Deny");
    await m.view.user.keyboard("{Tab}");
    expect(await unseenWhenGranted(m, all, () => context.reads() > 0)).toEqual([]);
  });

  it("takes one press where all of it fits", async () => {
    const { m, context } = await ask("note", [100, 30]);
    // The broad choice is on offer too, so its risk is on the card as well.
    expect(m.view.frame()).toContain("reads one more server");
    await press(m, /Allow Once/u);
    expect(context.reads()).toBe(1);
  });
});
