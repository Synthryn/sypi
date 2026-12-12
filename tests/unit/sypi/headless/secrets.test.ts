import { afterEach, describe, expect, it, vi } from "vitest";
import { editor, init } from "../acp/editor.ts";
import { io, ndjson, run, start } from "./harness.ts";

const KEY = "sk-or-TESTKEY000000";

/**
 * Model services that fail and quote the key back, each in its own way; `shown` says whether the
 * failure's reason reaches the user (with the key masked) or is dropped.
 */
const failures: Record<string, { fetcher: () => Promise<Response>; shown: boolean }> = {
  "a refused key whose body quotes it": {
    fetcher: () =>
      Promise.resolve(
        Response.json(
          { error: { message: `Incorrect API key provided: ${KEY}` } },
          { status: 401 },
        ),
      ),
    shown: true,
  },
  "an error event in the stream that quotes it": {
    fetcher: () =>
      Promise.resolve(
        new Response(`data: ${JSON.stringify({ error: { message: `bad key ${KEY}` } })}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        }),
      ),
    shown: false,
  },
  "a transport failure whose message quotes it": {
    fetcher: () => Promise.reject(new Error(`connect failed for Bearer ${KEY}`)),
    shown: true,
  },
};

describe.each(Object.entries(failures))("a run that fails with %s", (_name, { fetcher, shown }) => {
  it("keeps the key out of --print --json", async () => {
    const runtime = await start({ apiKey: KEY, fetcher });
    const streams = io();
    expect(await run(runtime, ["--print", "--json", "hello"], streams)).not.toBe(0);
    expect(runtime.bodies).not.toHaveLength(0);
    expect(`${streams.out}${streams.err}`).not.toContain(KEY);
    expect(streams.out.includes("[redacted]")).toBe(shown);
  }, 30_000);

  it("keeps the key out of ndjson", async () => {
    const runtime = await start({ apiKey: KEY, fetcher });
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    session.input.send({ type: "prompt", id: "p", text: "hello" });
    await session.next({ type: "done" });
    session.input.end();
    await session.finished;
    expect(runtime.bodies).not.toHaveLength(0);
    expect(JSON.stringify(session.events)).not.toContain(KEY);
    expect(JSON.stringify(session.events).includes("[redacted]")).toBe(shown);
  }, 30_000);

  it("keeps the key out of acp", async () => {
    const runtime = await start({ apiKey: KEY, fetcher });
    const e = await editor(runtime);
    await init(e);
    const { sessionId } = await e.call<{ sessionId: string }>("session/new", {
      cwd: e.workspace(),
      mcpServers: [],
    });
    const answer = await e
      .call("session/prompt", { sessionId, prompt: [{ type: "text", text: "hello" }] })
      .then(
        (value) => JSON.stringify(value),
        (error: unknown) => (error instanceof Error ? error.message : JSON.stringify(error)),
      );
    await e.close();
    expect(runtime.bodies).not.toHaveLength(0);
    expect(`${answer}${JSON.stringify(e.updates)}${e.stderr.join("")}`).not.toContain(KEY);
  }, 30_000);
});

afterEach(() => void vi.unstubAllGlobals());

it("lists signed-in accounts for sign-out without their key", async () => {
  // OpenRouter answers the sign-in's key check, so the account is stored without the network.
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ data: [] })));
  const runtime = await start();
  const session = ndjson(runtime);
  await session.next({ type: "ready" });
  session.input.send({
    type: "login",
    id: "in",
    provider: "openrouter",
    model: "openai/gpt-5-mini",
    key: KEY,
  });
  const signedIn = await session.next({ id: "in" });
  session.input.send({ type: "get_logout_accounts", id: "out" });
  const listed = await session.next({ id: "out" });
  session.input.end();
  await session.finished;
  expect(signedIn).toMatchObject({ type: "response", signedIn: true });
  const accounts = listed["accounts"] as Record<string, unknown>[];
  expect(accounts.some((account) => account["provider"] === "openrouter")).toBe(true);
  expect(accounts).toHaveLength(1);
  for (const account of accounts)
    expect(Object.keys(account).toSorted()).toEqual([
      "accountId",
      "active",
      "credentialId",
      "model",
      "provider",
    ]);
  expect(JSON.stringify(listed)).not.toContain(KEY);
}, 30_000);
