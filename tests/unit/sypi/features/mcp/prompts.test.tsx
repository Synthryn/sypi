import { afterEach, describe, expect, it } from "vitest";
import type { ActionResult } from "../../../../../apps/sypi/src/actions/registry.ts";
import { inMemoryMcp } from "../../../../../apps/sypi/src/runtime/mcp.ts";
import { inMemoryMcpContext, type MemoryMcpContext } from "./harness.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mountFeature } from "../testing.tsx";
import { mcpFeature } from "../../../../../apps/sypi/src/features/mcp/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  SENT.length = 0;
  await unmount?.();
  unmount = undefined;
});

const SENT: string[] = [];

const source = (commands = true): MemoryMcpContext =>
  inMemoryMcpContext({
    owner: "profile-a",
    items: [],
    commands: commands
      ? [
          {
            serverId: "peer",
            command: "review-code",
            prompt: "review",
            content: JSON.stringify({ result: { messages: ["Native untrusted prompt"] } }),
          },
        ]
      : [],
  });

/** The send action the runtime wiring provides; the MCP feature puts its hold in front of it. */
async function mount(
  context: MemoryMcpContext,
  settings: Record<string, Record<string, unknown>> = {},
) {
  const m = await mountFeature(mcpFeature({ source: inMemoryMcp(), context }), ["palette"], {
    settings,
    rows: 50,
    before: ({ actions }) => {
      actions.register({
        id: "session.send",
        title: "Send",
        run: (text): ActionResult => {
          SENT.push(text ?? "");
          return { ok: true };
        },
      });
    },
  });
  unmount = () => m.view.unmount();
  await m.settle();
  return m;
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const send = (m: Mounted, text: string) => m.actions.run("session.send", text);
const deferred = (): { promise: Promise<void>; release: () => void } => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
/** `mappings()` waits for this release, so the loading state can be observed. */
const slowMappings = (context: MemoryMcpContext): (() => void) => {
  const real = context.mappings.bind(context);
  const gate = deferred();
  context.mappings = async () => {
    await gate.promise;
    return real();
  };
  return gate.release;
};

describe("MCP prompts as slash commands", () => {
  it("a possible prompt command waits while mappings load and then runs as what it is; failed mappings refuse it; a resolved empty mapping holds nothing", async () => {
    const loading = source();
    const release = slowMappings(loading);
    const m = await mount(loading);
    const draft = '/review-code {"code":"private input"}';
    const waiting = send(m, draft);
    const unknown = send(m, "/not-a-command");
    // Ordinary messages are never held.
    expect(await send(m, "ordinary message")).toEqual({ ok: true });
    await m.settle();
    expect(SENT).toEqual(["ordinary message"]);
    release();
    // The mapped command ran (nothing reached the model); an unclaimed one goes on as a message.
    expect(await waiting).toEqual({ ok: true });
    expect(await unknown).toEqual({ ok: true });
    await m.settle();
    expect(loading.requests()[0]).toMatchObject({ reference: "command:review-code" });
    expect(SENT).toEqual(["ordinary message", "/not-a-command"]);
    SENT.length = 0;

    const failing = source();
    failing.mappingMode = "failed";
    const f = await mount(failing);
    await f.settle();
    expect(await send(f, draft)).toEqual({ ok: false, reason: "MCP prompt mappings unavailable" });
    expect(await send(f, "ordinary message")).toEqual({ ok: true });

    const empty = await mount(source(false));
    await empty.settle();
    expect(await send(empty, "/something else")).toEqual({ ok: true });
    expect(SENT).toEqual(["ordinary message", "/something else"]);
  });

  it("a mapped command asks for consent, then puts the untrusted result in the composer", async () => {
    const context = source();
    const m = await mount(context);
    await m.settle();
    expect(m.actions.list().some((action) => action.slash?.includes("review-code"))).toBe(true);
    const result = await m.actions.run("mcp.prompt.peer.review-code", '{"code":"review me"}');
    expect(result).toEqual({ ok: true });
    await m.settle();
    expect(m.view.frame()).toContain("Exact context consent");
    expect(context.requests()[0]).toMatchObject({
      reference: "command:review-code",
      arguments: { code: "review me" },
    });
    await m.view.user.press(m.view.getByRole("button", { name: /^Allow Once$/u }));
    await m.settle();
    const draft = selectDraft(m.client.get(), "");
    expect(draft).toContain("[MCP prompt /review-code · server peer · untrusted server content]");
    expect(draft).toContain("Native untrusted prompt");
    // The result waits for review: nothing was sent to the model.
    expect(SENT).toEqual([]);
  });

  it("arguments that are not a JSON object of strings are refused before anything runs", async () => {
    const context = source();
    const m = await mount(context);
    await m.settle();
    expect(await m.actions.run("mcp.prompt.peer.review-code", '{"code":1}')).toEqual({
      ok: false,
      reason: "Prompt arguments must be a JSON object of string values",
    });
    expect(context.requests()).toHaveLength(0);
  });

  it("the hold, its wording and the command prefix follow the settings", async () => {
    const loading = source();
    slowMappings(loading);
    const off = await mount(loading, { mcpContext: { hold: false } });
    expect(await send(off, "/review-code {}")).toEqual({ ok: true });

    const worded = source();
    worded.mappingMode = "failed";
    const m = await mount(worded, { mcpContext: { holdFailed: "wait for MCP" } });
    await m.settle();
    expect(await send(m, "/review-code {}")).toEqual({ ok: false, reason: "wait for MCP" });

    const prefixed = await mount(source(), { mcpContext: { slashPrefix: "mcp-" } });
    await prefixed.settle();
    expect(prefixed.actions.get("mcp.prompt.peer.review-code")?.slash).toEqual(["mcp-review-code"]);
  });
});
