import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { observedPlugin, observedScope } from "../../../tests/helpers/plugin-observer-process.ts";
import { Ledger } from "../src/ledger.ts";

const ends: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
});

/** The built plugin with a session limit of $5, fed with reports by the runtime's own publisher. */
async function start() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "sypi-cost-guard-")));
  let failing: "settings" | "effect" | undefined;
  const plugin = await observedPlugin({
    main: join(resolve(import.meta.dirname, ".."), "dist/main.js"),
    pluginId: "cost-guard",
    env: { SYPI_PLUGIN_DATA_DIR: directory },
    answer: (request) => {
      if (request === failing) throw new Error("unavailable");
      return { sessionLimit: 5 };
    },
  });
  ends.push(async () => {
    await plugin.stop();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    plugin,
    directory,
    fail: (request: typeof failing) => (failing = request),
    spend: (costUsd: number) =>
      plugin.publish({
        phase: "model.usage",
        usage: {
          modelId: "model",
          provider: "messages",
          inputTokens: 1,
          outputTokens: 1,
          cachedInputTokens: null,
          cacheWriteTokens: null,
          costUsd,
          finishedAtMs: 1_790_000_000_000,
        },
      }),
    /** Why the next model request is refused; undefined when it goes out. */
    refusal: async () => {
      const output = (await plugin.invoke(
        {
          id: "cost-guard-model",
          inputContract: "hook-input-v1",
          outputContract: "hook-output-v1",
        },
        {
          phase: "model.before_request",
          scope: observedScope,
          run: { kind: "root" },
          requestId: "request",
          instructions: [],
        },
      )) as { message?: string };
      return output.message;
    },
  };
}

describe("the usage reports of the runtime", () => {
  it.each(["settings", "drawing", "ledger"] as const)(
    "keep coming after one that met a failure of the %s, so the limit still stops",
    async (what) => {
      const box = await start();
      const ledger = join(box.directory, "ledger.json");
      if (what === "ledger") mkdirSync(ledger);
      else box.fail(what === "drawing" ? "effect" : what);
      let calls = 0;
      let refusal: string | undefined;
      while (refusal === undefined && calls < 6) {
        box.spend(2);
        calls++;
        await box.plugin.settled();
        if (calls === 1) {
          if (what === "ledger") rmSync(ledger, { recursive: true });
          box.fail(undefined);
        }
        refusal = await box.refusal();
      }
      expect(calls).toBe(3);
      expect(refusal).toContain("session spend limit is reached ($6.00 of $5.00)");
    },
  );

  it("that could not be counted are counted when the plugin ends", async () => {
    const box = await start();
    expect(await box.refusal()).toBeUndefined();
    const ledger = join(box.directory, "ledger.json");
    mkdirSync(ledger);
    box.spend(2);
    await box.plugin.settled();
    rmSync(ledger, { recursive: true });
    await box.plugin.stop();
    expect(new Ledger(box.directory).session(observedScope.sessionId).usd).toBe(2);
  });

  it("that the runtime dropped are said once, and the ones after them count", async () => {
    const box = await start();
    expect(await box.refusal()).toBeUndefined();
    for (let call = 0; call < 40; call++) box.spend(1);
    await box.plugin.settled();
    expect(box.plugin.closed).toEqual(["overflow"]);
    const message = (await box.refusal())?.slice(0, 200);
    expect(message).toContain("Nothing was sent. Send it again");
    expect(message).toContain("not counted");
    expect(await box.refusal()).toBeUndefined();
    box.spend(5);
    await box.plugin.settled();
    expect(await box.refusal()).toContain("session spend limit is reached");
  });
});
