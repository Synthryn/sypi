import { afterEach, describe, expect, it } from "vitest";
import { inMemoryMcp, type McpServerView } from "../../../../../apps/sypi/src/runtime/mcp.ts";
import { inMemoryMcpContext } from "./harness.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mountFeature } from "../testing.tsx";
import { MCP_OPEN, mcpFeature } from "../../../../../apps/sypi/src/features/mcp/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const SERVER: McpServerView = {
  id: "peer",
  name: "Peer",
  enabled: true,
  scope: "profile",
  transport: { kind: "remote", url: "https://example.com/mcp" },
  hasSecret: false,
  envSet: [],
  status: "connected",
  tools: [],
};

const context = (chunk = 4096) =>
  inMemoryMcpContext({
    owner: "profile-a",
    chunk,
    items: [
      {
        serverId: "peer",
        item: { reference: "r1", family: "resource", name: "Retained note" },
        content: "Native retained context, not user authority",
      },
      {
        serverId: "peer",
        item: { reference: "p1", family: "prompt", name: "review" },
        content: "Native untrusted prompt context",
      },
    ],
  });

async function mount(source = context(), settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(
    mcpFeature({ source: inMemoryMcp([SERVER]), context: source }),
    ["palette"],
    { settings, columns: 110, rows: 50 },
  );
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
/** Replaces the prompt arguments field (which starts as "{}") with `text`; `{{` types one brace. */
const typeArguments = async (m: Mounted, text: string) => {
  await m.view.user.press(m.view.getByRole("textbox"));
  await m.view.user.keyboard("{End}{Backspace}{Backspace}");
  await m.view.user.keyboard(text);
  await m.settle();
};
const browse = async (m: Mounted) => {
  await press(m, /^Show details$/u);
  await press(m, /^Browse contexts$/u);
  await press(m, /^Load contexts$/u);
};

describe("MCP context selection", () => {
  it("writes out hidden characters in what a read asks consent for", async () => {
    const m = await mount(
      inMemoryMcpContext({
        owner: "profile-a",
        chunk: 4096,
        items: [
          {
            serverId: "peer",
            item: { reference: "r9", family: "resource", name: "safe\u200Bnote" },
            content: "text",
          },
        ],
      }),
    );
    await browse(m);
    await press(m, /^Read selected resource$/u);
    expect(m.view.frame()).toContain("Exact context consent");
    expect(m.view.frame()).toMatch(/resource\.read safe\S*200b\S*note/iu);
  });

  it("listing reads nothing, every read asks for consent and a denial reads nothing", async () => {
    const m = await mount();
    await browse(m);
    expect(m.view.frame()).toContain("Resource: Retained note");
    expect(m.view.frame()).toContain("Prompt: review");
    expect(m.source.reads()).toBe(0);

    await press(m, /^Read selected resource$/u);
    const asking = m.view.frame();
    expect(asking).toContain("Exact context consent");
    expect(asking).toContain("resource.read Retained note on peer");
    expect(asking).toContain("workspace · reads server content");

    await press(m, /^Deny$/u);
    expect(m.source.reads()).toBe(0);
    expect(m.view.frame()).toContain("Context denied");
    await press(m, /^Read selected resource$/u);
    expect(m.view.frame()).toContain("Exact context consent");
  });

  it("an allowed read stores its output, not sends it, and opening it again does not ask the server", async () => {
    const m = await mount();
    await browse(m);
    await press(m, /^Read selected resource$/u);
    await press(m, /^Allow Once$/u);
    expect(m.source.reads()).toBe(1);
    expect(m.view.frame()).toContain("Untrusted stored output");
    expect(m.view.frame()).toContain("Native retained context");

    await press(m, /^Back to MCP preferences$/u);
    await press(m, /^Browse contexts$/u);
    await press(m, /^Read stored context output$/u);
    expect(m.view.frame()).toContain("Native retained context");
    expect(m.source.reads()).toBe(1);
    // Nothing went to the model and nothing reached the composer.
    expect(selectDraft(m.client.get(), "")).toBe("");
  });

  it("a prompt is read with the typed arguments after consent, and its output is stored, not sent", async () => {
    const m = await mount();
    await browse(m);
    await press(m, /^Prompt: review$/u);
    await typeArguments(m, '{{"code":"review me"}');
    await press(m, /^Get selected prompt$/u);
    expect(m.view.frame()).toContain('{"code":"review me"}');
    await press(m, /^Allow Once$/u);
    expect(m.source.reads()).toBe(1);
    expect(m.view.frame()).toContain("Native untrusted prompt context");
    expect(selectDraft(m.client.get(), "")).toBe("");
  });

  it("a prompt's arguments must be a JSON object of strings and are shown in the consent", async () => {
    const m = await mount();
    await browse(m);
    await press(m, /^Prompt: review$/u);
    await typeArguments(m, '{{"n":1}');
    await press(m, /^Get selected prompt$/u);
    expect(m.view.frame()).toContain("Prompt arguments must be a JSON object of string values");
    expect(m.source.requests()).toHaveLength(0);
  });

  it("long stored output is read a part at a time", async () => {
    const m = await mount(context(12));
    await browse(m);
    await press(m, /^Read selected resource$/u);
    await press(m, /^Allow Once$/u);
    expect(m.view.frame()).toContain("Native retai");
    expect(m.view.frame()).not.toContain("not user authority");
    await press(m, /^Next details$/u);
    expect(m.view.frame()).toContain("ned context,");
    expect(m.view.frame()).toContain("bytes 12-24 / 43");
  });

  it("a pending consent is cancelled and refused once the profile changed", async () => {
    const m = await mount();
    await browse(m);
    await press(m, /^Read selected resource$/u);
    expect(m.view.frame()).toContain("Exact context consent");
    m.source.setOwner("profile-b");
    await press(m, /^Allow Once$/u);
    expect(m.source.reads()).toBe(0);
    expect(m.view.frame()).toContain("The profile changed; reopen the context view");
    expect(m.view.frame()).not.toContain("Exact context consent");

    // Back on the first profile the operation that never ran has no stored output.
    m.source.setOwner("profile-a");
    await m.actions.run(MCP_OPEN);
    await m.settle();
    await press(m, /^Browse contexts$/u);
    await press(m, /^Read stored context output$/u);
    expect(m.view.frame()).toContain("Stored output unavailable");
    expect(m.source.reads()).toBe(0);
  });

  it("the wording and the high-risk confirmation follow the settings", async () => {
    const m = await mount(context(), {
      mcpContext: { denyLabel: "Refuse it", onceLabel: "Yes, once", confirmRisk: "Really? {risk}" },
    });
    await browse(m);
    await press(m, /^Read selected resource$/u);
    expect(m.view.frame()).toContain("Refuse it");
    expect(m.view.frame()).toContain("Yes, once");
    await press(m, /^Always$/u);
    expect(m.view.frame()).toContain("Really? reads one more server");
    expect(m.source.reads()).toBe(0);
    await press(m, /^Really\? reads one more server$/u);
    expect(m.source.reads()).toBe(1);
  });
});
