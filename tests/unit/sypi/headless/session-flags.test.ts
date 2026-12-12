import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseHeadless } from "../../../../apps/sypi/src/headless/args.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { io, ndjson, run, start } from "./harness.ts";

type Printed = { ok: boolean; sessionId: string; text: string };
const printed = (out: string): Printed => JSON.parse(out) as Printed;

describe("--fork in a headless run", () => {
  it("runs in a new session that carries the forked session's conversation", async () => {
    const runtime = await start();
    const first = io();
    expect(await run(runtime, ["--print", "--json", "remember the word heron"], first)).toBe(0);
    const original = printed(first.out).sessionId;

    const fresh = io();
    expect(await run(runtime, ["--print", "--json", "which word?"], fresh)).toBe(0);
    expect(runtime.bodies.at(-1)).not.toContain("remember the word heron");

    const forked = io();
    expect(
      await run(runtime, ["--print", "--json", "--fork", original, "which word?"], forked),
    ).toBe(0);
    expect(forked.err).toBe("");
    const result = printed(forked.out);
    expect(result.ok).toBe(true);
    expect(result.sessionId).not.toBe(original);
    expect(result.sessionId).not.toBe(printed(fresh.out).sessionId);
    expect(runtime.bodies.at(-1)).toContain("remember the word heron");
  });

  it("exits 1 naming a session it cannot find", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["--print", "--fork", "no-such-session", "hello"], streams)).toBe(1);
    expect(streams.err).toBe('sypi: no session "no-such-session" to fork\n');
    expect(runtime.bodies).toEqual([]);
  });

  it("refuses --continue or --profile beside it, as a usage error", () => {
    expect(() => parseHeadless(["--print", "--fork", "s1", "--continue", "hi"])).toThrow(
      /--fork cannot be combined with --continue or --profile/u,
    );
    expect(() => parseHeadless(["--print", "--fork", "s1", "--profile", "p", "hi"])).toThrow(
      /--fork cannot be combined/u,
    );
    expect(parseHeadless(["--print", "--fork", "s1", "hi"], { SYPI_PROFILE: "p" })).toMatchObject({
      fork: "s1",
      profile: undefined,
    });
  });
});

async function directoriesOf(runtime: Awaited<ReturnType<typeof start>>) {
  const client = createClientStore();
  const session = await runtime.open(parseHeadless(["--print", "x"]), {}, client);
  try {
    return await session.control.directories?.list();
  } finally {
    client.dispose();
    await session.close();
  }
}

describe("--add-dir in a headless run", () => {
  it("adds the directory to the workspace, resolving a relative one against --workspace", async () => {
    const runtime = await start();
    const extra = join(dirname(runtime.workspace), "extra");
    mkdirSync(extra);
    const streams = io();
    expect(
      await run(
        runtime,
        ["--print", "--workspace", runtime.workspace, "--add-dir", "../extra", "hello"],
        streams,
      ),
    ).toBe(0);
    expect(streams.err).toBe("");
    expect(await directoriesOf(runtime)).toMatchObject({
      ok: true,
      directories: [realpathSync(extra)],
    });
  });

  it("warns about a directory that does not exist and still runs the prompt", async () => {
    const runtime = await start();
    const missing = join(dirname(runtime.workspace), "missing");
    const streams = io();
    expect(await run(runtime, ["--print", "--add-dir", missing, "hello"], streams)).toBe(0);
    expect(streams.err).toBe(`sypi: warning: --add-dir: ${missing} does not exist\n`);
    expect(streams.out).toContain("answer");
    expect(await directoriesOf(runtime)).toMatchObject({ ok: true, directories: [] });
  });

  it("sends the refusal as a warning event in ndjson", async () => {
    const runtime = await start();
    const missing = join(dirname(runtime.workspace), "missing");
    const session = ndjson(runtime, ["--add-dir", missing]);
    expect(await session.next({ type: "warning" })).toMatchObject({
      message: `--add-dir: ${missing} does not exist`,
    });
    session.input.end();
    expect(await session.finished).toBe(0);
  });
});
